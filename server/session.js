const ACCESS = 'sb-access';
const REFRESH = 'sb-refresh';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* skip bad cookie */ }
    }
  }
  return out;
}

// Tokens live only in HttpOnly cookies: page JavaScript can never read them.
function setSessionCookies(res, session, config) {
  const base = { httpOnly: true, sameSite: 'lax', path: '/', secure: config.cookieSecure };
  res.cookie(ACCESS, session.access_token, { ...base, maxAge: (session.expires_in || 3600) * 1000 });
  res.cookie(REFRESH, session.refresh_token, { ...base, maxAge: config.sessionDays * 86400000 });
}

function clearSessionCookies(res, config) {
  const base = { httpOnly: true, sameSite: 'lax', path: '/', secure: config.cookieSecure };
  res.clearCookie(ACCESS, base);
  res.clearCookie(REFRESH, base);
}

// Validates the access token with Supabase Auth (refreshing it when expired) and attaches
// req.user and req.db (a Supabase client that acts as this user, so RLS applies).
function makeRequireAuth({ createAnon, createForUser, config }) {
  return async function requireAuth(req, res, next) {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const anon = createAnon();
      let access = cookies[ACCESS];
      let user = null;

      if (access) {
        const { data, error } = await anon.auth.getUser(access);
        if (!error && data?.user) user = data.user;
      }
      if (!user && cookies[REFRESH]) {
        const { data, error } = await anon.auth.refreshSession({ refresh_token: cookies[REFRESH] });
        if (!error && data?.session) {
          setSessionCookies(res, data.session, config);
          access = data.session.access_token;
          user = data.user || data.session.user;
        }
      }
      if (!user) {
        if (cookies[ACCESS] || cookies[REFRESH]) clearSessionCookies(res, config);
        return res.status(401).json({ error: 'login required' });
      }
      req.user = { id: user.id, email: user.email };
      req.db = createForUser(access);
      next();
    } catch (e) {
      next(e);
    }
  };
}

module.exports = { ACCESS, REFRESH, parseCookies, setSessionCookies, clearSessionCookies, makeRequireAuth };
