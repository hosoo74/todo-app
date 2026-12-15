// Test double for Supabase: a real Postgres (PGlite, in-process) runs the real migration file,
// with Supabase's roles (anon / authenticated) and auth.uid() imitated, so RLS and the SQL functions are
// exercised for real. Supabase Auth itself is imitated in memory (no network, no real project needed).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MIGRATION = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '001_init.sql'), 'utf8');

const PRELUDE = `
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text unique not null);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public, auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  -- what Supabase does for objects created in public: everything is granted, so the migration must revoke
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

// function name -> [param, sql type]  (mirrors what PostgREST does for supabase.rpc)
const SIGNATURES = {
  list_todos: [['p_q', 'text'], ['p_tag', 'text'], ['p_untagged', 'boolean'], ['p_done', 'boolean']],
  get_todo: [['p_id', 'bigint']],
  create_todo: [['p_title', 'text'], ['p_due_at', 'timestamptz'], ['p_tags', 'text[]']],
  update_todo: [['p_id', 'bigint'], ['p_patch', 'jsonb']],
  delete_todo: [['p_id', 'bigint']],
  list_tags: [],
  email_exists: [['p_email', 'text']],
};

async function createFake() {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  await pg.exec(PRELUDE);
  await pg.exec(MIGRATION);

  // ---- imitation of Supabase Auth ----
  const users = new Map();        // email -> { id, email, password }
  const accessTokens = new Map(); // token -> { userId, expiresAt }
  const refreshTokens = new Map(); // token -> userId
  const rand = (p) => `${p}_${crypto.randomBytes(16).toString('hex')}`;
  const userById = (id) => [...users.values()].find((u) => u.id === id);
  const pub = (u) => ({ id: u.id, email: u.email, identities: [{ id: u.id }] });

  function issue(user) {
    const access_token = rand('at');
    const refresh_token = rand('rt');
    accessTokens.set(access_token, { userId: user.id, expiresAt: Date.now() + 3600_000 });
    refreshTokens.set(refresh_token, user.id);
    return { access_token, refresh_token, expires_in: 3600, user: pub(user) };
  }
  const authError = (code, message, status) => ({ code, message, status, name: 'AuthApiError' });

  const authApi = {
    async signUp({ email, password }) {
      const key = email.toLowerCase();
      if (users.has(key)) return { data: { user: null, session: null }, error: authError('user_already_exists', 'User already registered', 422) };
      const id = crypto.randomUUID();
      users.set(key, { id, email: key, password });
      await pg.query('insert into auth.users (id, email) values ($1, $2)', [id, key]);
      return { data: { user: pub(users.get(key)), session: null }, error: null };
    },
    async signInWithPassword({ email, password }) {
      const u = users.get(email.toLowerCase());
      if (!u || u.password !== password) return { data: { user: null, session: null }, error: authError('invalid_credentials', 'Invalid login credentials', 400) };
      const session = issue(u);
      return { data: { user: session.user, session }, error: null };
    },
    async getUser(token) {
      const t = accessTokens.get(token);
      if (!t || t.expiresAt < Date.now()) return { data: { user: null }, error: authError('bad_jwt', 'invalid JWT', 401) };
      return { data: { user: pub(userById(t.userId)) }, error: null };
    },
    async refreshSession({ refresh_token }) {
      const uid = refreshTokens.get(refresh_token);
      if (!uid) return { data: { user: null, session: null }, error: authError('refresh_token_not_found', 'Invalid Refresh Token', 400) };
      refreshTokens.delete(refresh_token);
      const session = issue(userById(uid));
      return { data: { user: session.user, session }, error: null };
    },
    async setSession({ access_token, refresh_token }) { this._s = { access_token, refresh_token }; return { data: {}, error: null }; },
    async signOut() {
      if (this._s) { refreshTokens.delete(this._s.refresh_token); accessTokens.delete(this._s.access_token); }
      return { error: null };
    },
  };

  // ---- run SQL like PostgREST: as a role, with the caller's identity in the request settings ----
  async function asRole(role, userId, fn) {
    return pg.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId || '']);
      await tx.exec(`set local role ${role}`);
      return fn(tx);
    });
  }

  async function callRpc(role, userId, name, args = {}) {
    const sig = SIGNATURES[name];
    if (!sig) return { data: null, error: { code: '42883', message: `function ${name} not exposed` } };
    const named = []; const values = [];
    for (const [p, type] of sig) {
      if (!(p in args)) continue;
      values.push(type === 'jsonb' ? JSON.stringify(args[p]) : args[p]);
      named.push(`${p} => $${values.length}::${type}`);
    }
    try {
      const rows = await asRole(role, userId, (tx) => tx.query(`select public.${name}(${named.join(', ')}) as r`, values));
      return { data: rows.rows[0].r, error: null };
    } catch (e) {
      return { data: null, error: { code: e.code, message: e.message } };
    }
  }

  const createAnon = () => ({ auth: { ...authApi, _s: null }, rpc: (n, a) => callRpc('anon', null, n, a) });
  const createForUser = (token) => {
    const t = accessTokens.get(token);
    const valid = t && t.expiresAt > Date.now();
    return {
      rpc: (n, a) => (valid
        ? callRpc('authenticated', t.userId, n, a)
        : Promise.resolve({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } })),
    };
  };

  return {
    pg, asRole, createAnon, createForUser,
    config: { sessionDays: 7, cookieSecure: false },
    // test helpers
    expireAccessToken: (token) => { const t = accessTokens.get(token); if (t) t.expiresAt = 0; },
    userId: (email) => users.get(email.toLowerCase())?.id,
    close: () => pg.close(),
  };
}

module.exports = { createFake };
