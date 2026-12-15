const crypto = require('node:crypto');
const { db } = require('./db');

const COOKIE = 'sid';
const SESSION_DAYS = Number(process.env.SESSION_DAYS) || 7;

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code; // optional machine-readable reason the screen can react to
  }
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// SHA-256 over salt + password. Per-user random salt => equal passwords give different hashes.
const hashPassword = (salt, password) => sha256(`${salt}:${password}`);
const newSalt = () => crypto.randomBytes(16).toString('hex');

function verifyPassword(user, password) {
  // Unknown email: still do the work so response time does not reveal whether the account exists.
  const salt = user ? user.password_salt : '0'.repeat(32);
  const expected = Buffer.from(user ? user.password_hash : '0'.repeat(64), 'hex');
  const actual = Buffer.from(hashPassword(salt, password), 'hex');
  return crypto.timingSafeEqual(expected, actual) && !!user;
}

const normalizeEmail = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Session token: random value in an HttpOnly cookie; only its SHA-256 is stored in the DB.
function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86400000);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    sha256(token),
    userId,
    now.toISOString(),
    expires.toISOString()
  );
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: SESSION_DAYS * 86400000 });
}

function destroySession(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  res.clearCookie(COOKIE, { path: '/' });
}

function currentUser(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  return (
    db
      .prepare(
        `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`
      )
      .get(sha256(token), new Date().toISOString()) || null
  );
}

function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'login required' });
  req.user = user;
  next();
}

module.exports = {
  HttpError,
  hashPassword,
  newSalt,
  verifyPassword,
  normalizeEmail,
  EMAIL_RE,
  createSession,
  destroySession,
  currentUser,
  requireAuth,
};
