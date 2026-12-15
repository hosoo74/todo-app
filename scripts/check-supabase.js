// Checks your real Supabase project: node scripts/check-supabase.js [--with-users]
//   default       read-only checks: keys, migration applied, anonymous access really denied
//   --with-users  also creates two throw-away accounts and proves RLS keeps them apart
//                 (the two test users stay in Authentication > Users; delete them in the dashboard, the
//                  app has no key that could delete users)
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const { readConfig, createFactories } = require('../server/supabase');

let failures = 0;
const ok = (c, m, hint = '') => { console.log((c ? 'PASS ' : 'FAIL ') + m + (!c && hint ? `\n       -> ${hint}` : '')); if (!c) failures++; };

(async () => {
  let config;
  try { config = readConfig(); } catch (e) { console.error('FAIL ' + e.message); process.exit(1); }
  ok(true, `.env: SUPABASE_URL=${config.url}, key accepted (not a secret/service_role key)`);
  const { createAnon, createForUser } = createFactories(config);

  // ---- anonymous visitor (no login): must see nothing
  const anon = createAnon();
  for (const table of ['todos', 'tags', 'todo_tags']) {
    const { data, error } = await anon.from(table).select('*').limit(1);
    if (error?.code === 'PGRST205' || error?.code === '42P01') {
      ok(false, `table ${table} exists`, 'supabase/migrations/001_init.sql 을 SQL Editor 에서 실행했는지 확인하세요.');
    } else {
      ok(!!error || (Array.isArray(data) && data.length === 0), `anonymous read of ${table} is denied/empty (${error ? error.code : 'empty'})`);
    }
  }
  let r = await anon.rpc('list_todos');
  ok(!!r.error && r.error.code !== 'PGRST202', `anonymous call of list_todos is denied (${r.error?.code})`,
     r.error?.code === 'PGRST202' ? '함수가 없습니다. 001_init.sql 을 실행했는지 확인하세요.' : '');
  r = await anon.rpc('email_exists', { p_email: 'nobody-' + crypto.randomBytes(4).toString('hex') + '@example.invalid' });
  ok(!r.error && r.data === false, 'email_exists() works for anonymous callers and returns false for an unknown email', r.error?.message);

  if (!process.argv.includes('--with-users')) {
    console.log('\n(로그인한 사용자끼리 격리되는지까지 확인하려면: npm run check:supabase -- --with-users)');
    return;
  }

  // ---- two throw-away users
  const tag = crypto.randomBytes(3).toString('hex');
  const mk = async (name) => {
    const [local, domain] = (process.env.CHECK_EMAIL_BASE || 'rlscheck@example.com').split('@'); // Supabase rejects example.com: set CHECK_EMAIL_BASE to an address you own
    const email = `${local}+${name}-${tag}@${domain}`, password = `Check${tag}${name === 'a' ? '1' : '2'}x9`;
    const c = createAnon();
    const su = await c.auth.signUp({ email, password });
    if (su.error) throw new Error(`signUp failed: ${su.error.message}`);
    const si = await c.auth.signInWithPassword({ email, password });
    if (si.error) {
      throw new Error(si.error.code === 'email_not_confirmed'
        ? '이메일 인증이 켜져 있습니다. Dashboard > Authentication > Providers > Email 에서 "Confirm email" 을 끄고 다시 실행하세요.'
        : `signIn failed: ${si.error.message}`);
    }
    return { id: si.data.user.id, token: si.data.session.access_token, db: createForUser(si.data.session.access_token) };
  };
  let A, B;
  try { A = await mk('a'); B = await mk('b'); } catch (e) { ok(false, 'create test users', e.message); return; }
  ok(true, 'two test users created and logged in');

  const made = await A.db.rpc('create_todo', { p_title: 'RLS check (A)', p_due_at: null, p_tags: ['rls'] });
  ok(!made.error && made.data?.id, 'user A can create a todo', made.error?.message);
  const aId = made.data?.id;
  const bList = await B.db.rpc('list_todos');
  ok(!bList.error && bList.data.length === 0, 'user B does not see user A\'s todo', bList.error?.message);
  const bGet = await B.db.rpc('get_todo', { p_id: aId });
  ok(!bGet.error && bGet.data === null, 'user B cannot fetch A\'s todo by id');
  const bUpd = await B.db.rpc('update_todo', { p_id: aId, p_patch: { title: 'hacked' } });
  ok(!bUpd.error && bUpd.data === null, 'user B cannot edit A\'s todo');
  const bDel = await B.db.rpc('delete_todo', { p_id: aId });
  ok(!bDel.error && bDel.data === false, 'user B cannot delete A\'s todo');
  const direct = await B.db.from('todos').select('id');
  ok(!direct.error && direct.data.length === 0, 'direct table read as B returns no rows of A');
  const spoof = await B.db.from('todos').insert({ title: 'spoof', user_id: A.id });
  ok(!!spoof.error, `inserting a row owned by someone else is refused (${spoof.error?.code})`);
  const still = await A.db.rpc('get_todo', { p_id: aId });
  ok(still.data?.title === 'RLS check (A)', 'A\'s todo is untouched');

  await A.db.rpc('delete_todo', { p_id: aId });
  console.log(`\n테스트 사용자 2명(이메일에 +a-${tag}, +b-${tag} 가 붙은 계정)은 Dashboard > Authentication > Users 에서 지워 주세요.`);
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); }).finally(() => {
  console.log(failures ? `\n${failures}개 실패` : '\n전부 통과');
  process.exitCode = failures ? 1 : 0;
});
