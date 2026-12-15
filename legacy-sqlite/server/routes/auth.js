const express = require('express');
const { db } = require('../db');
const A = require('../auth');

const router = express.Router();

// Password rule: 8-20 characters, English letters and digits only, at least one of each.
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 20;
const PASSWORD_RULE_TEXT = `비밀번호는 ${PASSWORD_MIN}자 이상 ${PASSWORD_MAX}자 이하, 영문과 숫자를 모두 포함하고 영문·숫자만 사용할 수 있습니다.`;
const validPassword = (p) =>
  typeof p === 'string' && p.length >= PASSWORD_MIN && p.length <= PASSWORD_MAX &&
  /^[A-Za-z0-9]+$/.test(p) && /[A-Za-z]/.test(p) && /[0-9]/.test(p);

router.post('/signup', (req, res) => {
  const email = A.normalizeEmail(req.body?.email);
  const password = req.body?.password;

  if (!email || email.length > 255 || !A.EMAIL_RE.test(email)) throw new A.HttpError(400, '올바른 이메일을 입력해 주세요.');
  if (!validPassword(password)) throw new A.HttpError(400, PASSWORD_RULE_TEXT);

  const salt = A.newSalt();
  const hash = A.hashPassword(salt, password);
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    // First come, first served: an email already registered cannot be used again.
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      db.exec('ROLLBACK');
      throw new A.HttpError(409, '이미 사용 중인 이메일입니다.');
    }
    const isFirstUser = db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
    const r = db
      .prepare('INSERT INTO users (email, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(email, salt, hash, now);
    const userId = Number(r.lastInsertRowid);
    // Data created before accounts existed belongs to the first person who signs up.
    if (isFirstUser) {
      db.prepare('UPDATE todos SET user_id = ? WHERE user_id IS NULL').run(userId);
      db.prepare('UPDATE tags SET user_id = ? WHERE user_id IS NULL').run(userId);
    }
    db.exec('COMMIT');
    res.status(201).json({ id: userId, email });
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw e;
  }
});

router.post('/login', (req, res) => {
  const email = A.normalizeEmail(req.body?.email);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = email ? db.prepare('SELECT * FROM users WHERE email = ?').get(email) : null;
  // Unknown email and wrong password are told apart on purpose: the screen offers sign-up for an unknown email.
  if (!user) throw new A.HttpError(401, '존재하지 않는 이메일입니다.', 'EMAIL_NOT_FOUND');
  if (!A.verifyPassword(user, password)) throw new A.HttpError(401, '잘못된 로그인 정보입니다.', 'WRONG_PASSWORD');
  A.createSession(res, user.id);
  res.json({ id: user.id, email: user.email });
});

router.post('/logout', (req, res) => {
  A.destroySession(req, res);
  res.status(204).end();
});

router.get('/me', (req, res) => {
  const user = A.currentUser(req);
  if (!user) throw new A.HttpError(401, 'login required');
  res.json(user);
});

module.exports = { router };
