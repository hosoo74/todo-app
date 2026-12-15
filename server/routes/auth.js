const express = require('express');
const { HttpError } = require('../errors');
const V = require('../validate');
const S = require('../session');

// Sign-up / login go through Supabase Auth (passwords are stored and hashed by Supabase, never by this app).
function authRouter({ createAnon, createForUser, config }) {
  const router = express.Router();
  const requireAuth = S.makeRequireAuth({ createAnon, createForUser, config });

  const isAlreadyRegistered = (error) =>
    error?.code === 'user_already_exists' || /already (been )?registered/i.test(error?.message || '');

  router.post('/signup', async (req, res) => {
    const email = V.normalizeEmail(req.body?.email);
    const password = req.body?.password;
    if (!email || email.length > 255 || !V.EMAIL_RE.test(email)) throw new HttpError(400, '올바른 이메일을 입력해 주세요.');
    if (!V.validPassword(password)) throw new HttpError(400, V.PASSWORD_RULE_TEXT);

    const { data, error } = await createAnon().auth.signUp({ email, password });
    if (error) {
      if (isAlreadyRegistered(error)) throw new HttpError(409, '이미 사용 중인 이메일입니다.');
      if (error.code === 'weak_password') throw new HttpError(400, V.PASSWORD_RULE_TEXT);
      if (error.status === 429 || /rate limit/i.test(error.code || error.message || '')) {
        throw new HttpError(429, '요청이 너무 많습니다. 잠시 뒤에 다시 시도해 주세요.');
      }
      const e = new HttpError(502, '가입 처리 중 오류가 발생했습니다.');
      e.cause = error;
      throw e;
    }
    // When email confirmation is on, an already-registered email is not an error: Supabase returns a user with no identities.
    if (!data?.user || (Array.isArray(data.user.identities) && data.user.identities.length === 0)) {
      throw new HttpError(409, '이미 사용 중인 이메일입니다.');
    }
    // Signing up does not log in (the user logs in next); any session Supabase returned is simply not used.
    res.status(201).json({ id: data.user.id, email: data.user.email || email });
  });

  router.post('/login', async (req, res) => {
    const email = V.normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email) throw new HttpError(401, '존재하지 않는 이메일입니다.', 'EMAIL_NOT_FOUND');
    if (!password) throw new HttpError(401, '잘못된 로그인 정보입니다.', 'WRONG_PASSWORD');

    const anon = createAnon();
    const { data, error } = await anon.auth.signInWithPassword({ email, password });
    if (error) {
      if (error.code === 'email_not_confirmed' || /not confirmed/i.test(error.message || '')) {
        throw new HttpError(403, '이메일 인증이 필요합니다.', 'EMAIL_NOT_CONFIRMED');
      }
      if (error.code === 'invalid_credentials' || /invalid login credentials/i.test(error.message || '')) {
        // Supabase answers the same for both cases; ask the email_exists() helper to tell them apart.
        const { data: exists, error: lookupError } = await anon.rpc('email_exists', { p_email: email });
        if (!lookupError && exists === false) throw new HttpError(401, '존재하지 않는 이메일입니다.', 'EMAIL_NOT_FOUND');
        throw new HttpError(401, '잘못된 로그인 정보입니다.', 'WRONG_PASSWORD');
      }
      if (error.status === 429) throw new HttpError(429, '요청이 너무 많습니다. 잠시 뒤에 다시 시도해 주세요.');
      const e = new HttpError(502, '로그인 처리 중 오류가 발생했습니다.');
      e.cause = error;
      throw e;
    }
    S.setSessionCookies(res, data.session, config);
    res.json({ id: data.user.id, email: data.user.email });
  });

  router.post('/logout', async (req, res) => {
    const c = S.parseCookies(req.headers.cookie);
    if (c[S.ACCESS] && c[S.REFRESH]) {
      try {
        const client = createAnon();
        await client.auth.setSession({ access_token: c[S.ACCESS], refresh_token: c[S.REFRESH] });
        await client.auth.signOut({ scope: 'local' }); // revoke this session's refresh token at Supabase
      } catch { /* cookies are cleared below either way */ }
    }
    S.clearSessionCookies(res, config);
    res.status(204).end();
  });

  router.get('/me', requireAuth, (req, res) => res.json(req.user));

  return router;
}

module.exports = { authRouter };
