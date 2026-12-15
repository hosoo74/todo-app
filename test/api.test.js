// Run with: npm test
// Backend + the real SQL migration run against an in-process Postgres (see fake-supabase.js).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFake } = require('./fake-supabase');
const { createApp } = require('../server/app');
const { readConfig, isSecretKey } = require('../server/supabase');

let fake, server, base;

before(async () => {
  fake = await createFake();
  server = createApp({ createAnon: fake.createAnon, createForUser: fake.createForUser, config: fake.config }).listen(0);
  base = `http://localhost:${server.address().port}`;
});
after(async () => { server.close(); await fake.close(); });

// tiny HTTP client with its own cookie jar (one per "browser")
function browser() {
  const jar = new Map();
  const call = async (method, url, body, { ctype = 'application/json', headers = {} } = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(base + url, {
      method,
      headers: { ...(ctype ? { 'content-type': ctype } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    for (const sc of r.headers.getSetCookie()) {
      const [kv] = sc.split(';'); const i = kv.indexOf('=');
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (v === '' || /expires=thu, 01 jan 1970/i.test(sc)) jar.delete(k); else jar.set(k, v);
    }
    const t = await r.text(); let json = null; try { json = t ? JSON.parse(t) : null; } catch { /* html */ }
    return { status: r.status, json, text: t, setCookie: r.headers.getSetCookie() };
  };
  call.jar = jar;
  return call;
}
async function account(email, password) {
  const b = browser();
  assert.equal((await b('POST', '/api/auth/signup', { email, password })).status, 201);
  assert.equal((await b('POST', '/api/auth/login', { email, password })).status, 200);
  return b;
}

// ------------------------------------------------------------------ auth
test('signup rules: email format and password 8-20 chars, letters + digits only', async () => {
  const b = browser();
  const bad = ['short1', 'abcdefgh', '12345678', 'abc12345!', 'abc 12345', '비밀번호abc123', 'abcdefgh1234567890zzz'];
  for (const pw of bad) assert.equal((await b('POST', '/api/auth/signup', { email: 'rule@t.com', password: pw })).status, 400, pw);
  assert.equal((await b('POST', '/api/auth/signup', { email: 'not-an-email', password: 'abc12345' })).status, 400);
  assert.equal((await b('POST', '/api/auth/signup', { email: 'rule1@t.com', password: 'abc12345' })).status, 201);
  assert.equal((await b('POST', '/api/auth/signup', { email: 'rule2@t.com', password: 'abcdefgh1234567890zz' })).status, 201);
});

test('same email cannot sign up twice (case/space insensitive); signup does not log in', async () => {
  const b = browser();
  const r = await b('POST', '/api/auth/signup', { email: 'First@Test.com', password: 'first1234' });
  assert.equal(r.status, 201);
  assert.equal(r.json.email, 'first@test.com');
  assert.equal(r.setCookie.length, 0, 'no cookie after signup');
  assert.equal((await b('POST', '/api/auth/signup', { email: ' FIRST@test.com ', password: 'other1234' })).status, 409);
  assert.equal((await b('GET', '/api/auth/me')).status, 401);
});

test('login: wrong password vs unknown email are told apart; email is case-insensitive', async () => {
  const b = browser();
  await b('POST', '/api/auth/signup', { email: 'login@test.com', password: 'login1234' });
  let r = await b('POST', '/api/auth/login', { email: 'login@test.com', password: 'wrong12345' });
  assert.equal(r.status, 401); assert.equal(r.json.code, 'WRONG_PASSWORD'); assert.equal(r.json.error, '잘못된 로그인 정보입니다.');
  r = await b('POST', '/api/auth/login', { email: 'nobody@test.com', password: 'whatever12' });
  assert.equal(r.status, 401); assert.equal(r.json.code, 'EMAIL_NOT_FOUND'); assert.equal(r.json.error, '존재하지 않는 이메일입니다.');
  r = await b('POST', '/api/auth/login', { email: 'LOGIN@Test.com', password: 'wrong12345' });
  assert.equal(r.json.code, 'WRONG_PASSWORD', 'existing email in other case is not "not found"');
  r = await b('POST', '/api/auth/login', { email: ' LOGIN@Test.com ', password: 'login1234' });
  assert.equal(r.status, 200);
  assert.equal((await b('GET', '/api/auth/me')).json.email, 'login@test.com');
});

test('session cookies are HttpOnly + SameSite=Lax; tokens never appear in a response body', async () => {
  const b = browser();
  await b('POST', '/api/auth/signup', { email: 'ck@test.com', password: 'cookie1234' });
  const r = await b('POST', '/api/auth/login', { email: 'ck@test.com', password: 'cookie1234' });
  assert.equal(r.setCookie.length, 2);
  for (const c of r.setCookie) { assert.match(c, /HttpOnly/i); assert.match(c, /SameSite=Lax/i); }
  assert.ok(!r.text.includes('at_') && !r.text.includes('rt_'), 'no token in body');
  assert.deepEqual(Object.keys(r.json).sort(), ['email', 'id']);
});

test('protected routes need login; garbage / forged cookies are rejected', async () => {
  const b = browser();
  for (const u of ['/api/todos', '/api/tags', '/api/todos/1', '/api/auth/me']) assert.equal((await b('GET', u)).status, 401, u);
  assert.equal((await b('POST', '/api/todos', { title: 'x' })).status, 401);
  assert.equal((await b('PATCH', '/api/todos/1', { title: 'x' })).status, 401);
  assert.equal((await b('DELETE', '/api/todos/1')).status, 401);
  const forged = browser();
  forged.jar.set('sb-access', 'garbage'); forged.jar.set('sb-refresh', 'garbage');
  assert.equal((await forged('GET', '/api/todos')).status, 401);
  const sql = browser(); sql.jar.set('sb-access', encodeURIComponent("' OR '1'='1"));
  assert.equal((await sql('GET', '/api/todos')).status, 401);
});

test('expired access token is refreshed with the refresh cookie; logout revokes the session', async () => {
  const b = await account('refresh@test.com', 'refresh1234');
  const oldAccess = b.jar.get('sb-access');
  fake.expireAccessToken(oldAccess);
  const r = await b('GET', '/api/todos');
  assert.equal(r.status, 200, 'silently refreshed');
  assert.notEqual(b.jar.get('sb-access'), oldAccess, 'new access cookie issued');
  const refreshBefore = b.jar.get('sb-refresh');
  assert.equal((await b('POST', '/api/auth/logout')).status, 204);
  assert.equal((await b('GET', '/api/todos')).status, 401);
  const replay = browser(); replay.jar.set('sb-refresh', refreshBefore);
  assert.equal((await replay('GET', '/api/todos')).status, 401, 'revoked refresh token is useless');
});

// ------------------------------------------------------------------ todos
test('todo CRUD, KST input stored as UTC, ordering, filters', async () => {
  const b = await account('crud@test.com', 'crud12345');
  let r = await b('POST', '/api/todos', { title: '보고서 작성', dueAt: '2026-12-20T18:00', tags: ['업무', '중요', '업무'] });
  assert.equal(r.status, 201);
  assert.equal(r.json.dueAt, '2026-12-20T09:00:00.000Z', 'KST 18:00 -> UTC 09:00');
  assert.equal(r.json.tags.length, 2, 'duplicate tag collapsed');
  const a = r.json.id;
  const soon = (await b('POST', '/api/todos', { title: '장보기', dueAt: '2026-12-16T10:00:00+09:00', tags: ['개인'] })).json.id;
  const none = (await b('POST', '/api/todos', { title: '마감 없음' })).json.id;
  r = await b('GET', '/api/todos');
  assert.deepEqual(r.json.map((t) => t.id), [soon, a, none], 'nearest due first, no due date last');
  r = await b('PATCH', `/api/todos/${soon}`, { isDone: true });
  assert.equal(r.json.isDone, true);
  assert.equal((await b('GET', '/api/todos')).json.at(-1).id, soon, 'finished items last');
  r = await b('PATCH', `/api/todos/${a}`, { title: '보고서 수정', dueAt: null });
  assert.equal(r.json.title, '보고서 수정'); assert.equal(r.json.dueAt, null);
  assert.equal(r.json.tags.length, 2, 'tags untouched when not sent');
  r = await b('PATCH', `/api/todos/${a}`, { tags: ['업무'] });
  assert.deepEqual(r.json.tags.map((t) => t.name), ['업무']);
  assert.equal((await b('GET', '/api/todos?tag=' + encodeURIComponent('업무'))).json.length, 1);
  assert.equal((await b('GET', '/api/todos?q=' + encodeURIComponent('보고'))).json.length, 1);
  assert.equal((await b('GET', '/api/todos?q=%25')).json.length, 0, '% is searched literally');
  assert.equal((await b('GET', '/api/todos?untagged=true')).json.map((t) => t.id).join(), String(none));
  assert.equal((await b('GET', '/api/todos?done=true')).json.length, 1);
  r = await b('GET', '/api/tags');
  assert.equal(r.json.untaggedCount, 1);
  assert.equal(r.json.tags.find((t) => t.name === '업무').todoCount, 1);
  assert.equal((await b('DELETE', `/api/todos/${a}`)).status, 204);
  assert.equal((await b('GET', `/api/todos/${a}`)).status, 404);
  r = await b('GET', '/api/tags');
  assert.equal(r.json.tags.find((t) => t.name === '업무').todoCount, 0, 'link rows removed with the todo');
});

test('input validation: empty title, bad date, tag longer than 10 chars, bad id', async () => {
  const b = await account('val@test.com', 'valid1234');
  assert.equal((await b('POST', '/api/todos', { title: '  ' })).status, 400);
  assert.equal((await b('POST', '/api/todos', { title: 'x', dueAt: 'garbage' })).status, 400);
  assert.equal((await b('POST', '/api/todos', { title: 'x', tags: ['가나다라마바사아자차'] })).status, 201);
  assert.equal((await b('POST', '/api/todos', { title: 'x', tags: ['가나다라마바사아자차카'] })).status, 400);
  assert.equal((await b('POST', '/api/todos', { title: 'x', tags: [{ id: 1 }] })).status, 400);
  assert.equal((await b('GET', '/api/todos/abc')).status, 400);
  assert.equal((await b('GET', '/api/todos/999999')).status, 404);
  assert.equal((await b('GET', '/api/nope')).status, 404);
});

// ------------------------------------------------------------------ isolation between users (through the API)
test('user B can never read, change, delete or claim user A todos', async () => {
  const A = await account('alice@test.com', 'alice1234');
  const B = await account('bob@test.com', 'bobby1234');
  const bobId = fake.userId('bob@test.com'), aliceId = fake.userId('alice@test.com');
  const bobTodo = (await B('POST', '/api/todos', { title: '밥의 비밀 일정', tags: ['밥태그'] })).json.id;
  const aliceTodo = (await A('POST', '/api/todos', { title: '앨리스 일정', tags: ['앨리스태그'] })).json.id;
  const ownerOf = async (id) => (await fake.pg.query('select user_id from public.todos where id = $1', [id])).rows[0]?.user_id;

  // spoofing the owner when creating / editing
  for (const f of ['user_id', 'userId', 'owner', 'ownerId', 'id']) {
    const r = await A('POST', '/api/todos', { title: `위조-${f}`, [f]: f === 'id' ? bobTodo : bobId });
    assert.equal(r.status, 201); assert.equal(await ownerOf(r.json.id), aliceId, f);
  }
  let r = await A('POST', '/api/todos', { title: '헤더 위조' }, { headers: { 'x-user-id': bobId } });
  assert.equal(await ownerOf(r.json.id), aliceId);
  await A('PATCH', `/api/todos/${aliceTodo}`, { user_id: bobId, userId: bobId });
  assert.equal(await ownerOf(aliceTodo), aliceId, 'owner unchanged by PATCH body');

  // touching Bob's todo
  assert.equal((await A('GET', `/api/todos/${bobTodo}`)).status, 404);
  assert.equal((await A('PATCH', `/api/todos/${bobTodo}`, { title: '해킹됨', user_id: aliceId })).status, 404);
  assert.equal((await A('DELETE', `/api/todos/${bobTodo}`)).status, 404);
  const row = (await fake.pg.query('select title, user_id from public.todos where id = $1', [bobTodo])).rows[0];
  assert.deepEqual([row.title, row.user_id], ['밥의 비밀 일정', bobId]);
  assert.equal((await fake.pg.query('select count(*)::int n from public.todo_tags where todo_id = $1', [bobTodo])).rows[0].n, 1);

  // enumeration, lists, search, tags
  const max = (await fake.pg.query('select max(id)::int m from public.todos')).rows[0].m;
  for (let i = 1; i <= max + 3; i++) {
    const g = await A('GET', `/api/todos/${i}`);
    if (g.status === 200) assert.equal(await ownerOf(i), aliceId, `todo ${i} leaked`);
  }
  assert.ok(!(await A('GET', '/api/todos')).text.includes('밥의'));
  assert.ok(!(await A('GET', '/api/tags')).text.includes('밥태그'));
  assert.equal((await A('GET', '/api/todos?tag=' + encodeURIComponent('밥태그'))).json.length, 0);
  for (const q of ["' OR 1=1 --", "%' OR '1'='1", '%']) {
    assert.ok(!(await A('GET', '/api/todos?q=' + encodeURIComponent(q))).text.includes('밥의'), q);
  }
  r = await A('PATCH', `/api/todos/${aliceTodo}`, { tags: ['밥태그'] });
  const owners = (await fake.pg.query("select user_id from public.tags where name = '밥태그'")).rows.map((x) => x.user_id).sort();
  assert.deepEqual(owners, [aliceId, bobId].sort(), 'same tag name = separate per-user tag rows');
  assert.equal((await fake.pg.query('select count(*)::int n from public.todo_tags where todo_id = $1', [bobTodo])).rows[0].n, 1);

  // sessions are independent
  await A('POST', '/api/auth/logout');
  assert.equal((await A('GET', '/api/todos')).status, 401);
  assert.equal((await B('GET', '/api/todos')).status, 200);
});

test('cross-site style requests (text/plain, form) cannot create todos', async () => {
  const b = await account('csrf@test.com', 'csrf12345');
  const count = async () => (await b('GET', '/api/todos')).json.length;
  const before = await count();
  assert.equal((await b('POST', '/api/todos', JSON.stringify({ title: 'x' }), { ctype: 'text/plain' })).status, 400);
  assert.equal((await b('POST', '/api/todos', 'title=x', { ctype: 'application/x-www-form-urlencoded' })).status, 400);
  assert.equal(await count(), before);
});

// ------------------------------------------------------------------ RLS directly in Postgres (backend bypassed)
test('RLS: anon has no access; a user sees only own rows; spoofed inserts / owner changes are refused', async () => {
  const A = await account('rlsa@test.com', 'rlsa12345');
  const B = await account('rlsb@test.com', 'rlsb12345');
  const idA = fake.userId('rlsa@test.com'), idB = fake.userId('rlsb@test.com');
  const aTodo = (await A('POST', '/api/todos', { title: 'A-row', tags: ['t'] })).json.id;
  await B('POST', '/api/todos', { title: 'B-row', tags: ['t'] });
  const tagOfA = (await fake.pg.query('select id from public.tags where user_id = $1 limit 1', [idA])).rows[0].id;
  const tagOfB = (await fake.pg.query('select id from public.tags where user_id = $1 limit 1', [idB])).rows[0].id;

  const run = (role, uid, sql, params = []) => fake.asRole(role, uid, (tx) => tx.query(sql, params));
  const refused = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

  // anon: nothing, not even the table
  for (const t of ['todos', 'tags', 'todo_tags']) {
    assert.equal(await refused(run('anon', null, `select * from public.${t}`)), '42501', `anon select ${t}`);
  }
  assert.equal(await refused(run('anon', null, "insert into public.todos (title, user_id) values ('x', gen_random_uuid())")), '42501');
  assert.equal(await refused(run('anon', null, 'select public.list_todos()')), '42501', 'anon cannot call data functions');
  assert.equal(await refused(run('anon', null, 'select * from auth.users')), '42501', 'anon cannot read auth.users');
  assert.equal((await run('anon', null, "select public.email_exists('rlsa@test.com') as r")).rows[0].r, true, 'email_exists is the one public helper');

  // authenticated: only own rows
  assert.deepEqual((await run('authenticated', idA, 'select title from public.todos')).rows.map((r) => r.title).sort(), ['A-row']);
  assert.equal((await run('authenticated', idA, 'select count(*)::int n from public.tags')).rows[0].n, 1);
  assert.equal((await run('authenticated', idA, 'select count(*)::int n from public.todo_tags')).rows[0].n, 1);
  assert.equal((await run('authenticated', null, 'select count(*)::int n from public.todos')).rows[0].n, 0, 'no identity -> no rows');

  // spoofing
  assert.equal(await refused(run('authenticated', idA, 'insert into public.todos (title, user_id) values ($1, $2)', ['spoof', idB])), '42501', 'insert as someone else');
  assert.equal(await refused(run('authenticated', idA, 'update public.todos set user_id = $1 where id = $2', [idB, aTodo])), '42501', 'give my row away');
  assert.equal((await run('authenticated', idA, "update public.todos set title = 'hacked' where user_id = $1", [idB])).affectedRows, 0, "update B's rows touches nothing");
  assert.equal((await run('authenticated', idA, 'delete from public.todos where user_id = $1', [idB])).affectedRows, 0, "delete B's rows touches nothing");
  assert.equal(await refused(run('authenticated', idA, 'insert into public.todo_tags (todo_id, tag_id) values ($1, $2)', [aTodo, tagOfB])), '42501', "link my todo to B's tag");
  const bTodo = (await fake.pg.query('select id from public.todos where user_id = $1 limit 1', [idB])).rows[0].id;
  assert.equal(await refused(run('authenticated', idA, 'insert into public.todo_tags (todo_id, tag_id) values ($1, $2)', [bTodo, tagOfA])), '42501', "link B's todo to my tag");
  assert.equal((await run('authenticated', idA, 'select public.get_todo($1) as r', [bTodo])).rows[0].r, null, 'function respects RLS');
  assert.equal((await run('authenticated', idA, "select public.update_todo($1, '{\"title\":\"x\"}'::jsonb) as r", [bTodo])).rows[0].r, null);
  assert.equal((await run('authenticated', idA, 'select public.delete_todo($1) as r', [bTodo])).rows[0].r, false);
  assert.equal((await fake.pg.query('select count(*)::int n from public.todos where id = $1', [bTodo])).rows[0].n, 1, "B's row survived");
});

test('every public table has RLS enabled and forced, and no function runs as security definer except email_exists', async () => {
  const t = (await fake.pg.query("select relname, relrowsecurity, relforcerowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'")).rows;
  assert.ok(t.length >= 3);
  for (const r of t) { assert.equal(r.relrowsecurity, true, r.relname); assert.equal(r.relforcerowsecurity, true, r.relname); }
  const defs = (await fake.pg.query("select proname from pg_proc where pronamespace = 'public'::regnamespace and prosecdef")).rows.map((r) => r.proname);
  assert.deepEqual(defs, ['email_exists']);
});

// ------------------------------------------------------------------ keys & front end never touch Supabase
test('secret / service_role keys are refused as the client key', () => {
  const jwt = (role) => `h.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.s`;
  assert.equal(isSecretKey('sb_secret_abc'), true);
  assert.equal(isSecretKey(jwt('service_role')), true);
  assert.equal(isSecretKey(jwt('anon')), false);
  assert.equal(isSecretKey('sb_publishable_abc'), false);
  const env = { SUPABASE_URL: 'https://abcd.supabase.co' };
  assert.throws(() => readConfig({ ...env, SUPABASE_ANON_KEY: jwt('service_role') }), /secret|service_role/);
  assert.throws(() => readConfig({ ...env, SUPABASE_ANON_KEY: 'sb_secret_x' }), /secret|service_role/);
  assert.throws(() => readConfig({}), /SUPABASE_URL/);
  assert.throws(() => readConfig({ SUPABASE_URL: 'http://evil.example.com', SUPABASE_ANON_KEY: 'k' }), /형식/);
  assert.equal(readConfig({ ...env, SUPABASE_ANON_KEY: jwt('anon') }).url, 'https://abcd.supabase.co');
});

test('front end code never calls Supabase; backend never uses a service_role key', () => {
  const root = path.join(__dirname, '..');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(path.join(root, 'public'))) {
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(!/supabase|SUPABASE|createClient|sb_publishable|service_role/.test(s), `${path.relative(root, f)} mentions Supabase`);
  }
  const server = walk(path.join(root, 'server')).filter((f) => f.endsWith('.js'));
  for (const f of server) {
    const s = fs.readFileSync(f, 'utf8');
    if (path.basename(f) === 'supabase.js') continue; // the guard that rejects such keys lives here
    assert.ok(!/service_role|SERVICE_ROLE|sb_secret/.test(s), `${path.relative(root, f)} references a secret key`);
  }
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  assert.ok(!/SERVICE_ROLE|sb_secret/i.test(envExample.replace(/#.*$/gm, '')), '.env.example has no secret key variable');
});
