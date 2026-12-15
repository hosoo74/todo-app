const { createClient } = require('@supabase/supabase-js');

// The app only ever uses the public client key (publishable / anon). That key is safe to use with RLS:
// it has no power of its own, every data call carries the logged-in user's JWT.
// The RLS-bypassing secret / service_role key must never be configured here.
function isSecretKey(key) {
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      return payload.role === 'service_role';
    } catch { /* not a JWT-shaped key */ }
  }
  return false;
}

function readConfig(env = process.env) {
  const url = (env.SUPABASE_URL || '').trim();
  const key = (env.SUPABASE_ANON_KEY || '').trim();
  if (!url || !key) {
    throw new Error(
      'SUPABASE_URL 과 SUPABASE_ANON_KEY 가 .env 에 없습니다. README.md 의 "Supabase 설정" 순서를 따라 채워 주세요.'
    );
  }
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)\/?$/i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(url)) {
    throw new Error(`SUPABASE_URL 형식이 올바르지 않습니다: ${url} (예: https://abcdxyz.supabase.co)`);
  }
  if (isSecretKey(key)) {
    throw new Error(
      'SUPABASE_ANON_KEY 에 secret / service_role 키가 들어 있습니다. 이 키는 RLS를 우회하므로 사용할 수 없습니다. ' +
      '대시보드 Settings > API Keys 의 publishable(anon) 키를 넣어 주세요.'
    );
  }
  return {
    url,
    key,
    sessionDays: Number(env.SESSION_DAYS) || 7,
    cookieSecure: env.COOKIE_SECURE === 'true',
  };
}

const baseAuth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };

function createFactories(config) {
  return {
    // no user attached: only for sign-up / sign-in / token checks and the email_exists() lookup
    createAnon: () => createClient(config.url, config.key, { auth: baseAuth }),
    // acts as the logged-in user: the user's JWT is sent, so Postgres applies RLS to every call
    createForUser: (accessToken) =>
      createClient(config.url, config.key, {
        auth: baseAuth,
        global: { headers: { Authorization: `Bearer ${accessToken}` } },
      }),
  };
}

module.exports = { readConfig, createFactories, isSecretKey };
