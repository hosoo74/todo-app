const { HttpError } = require('./errors');

const MAX_TAG_LEN = 10; // tag names: 10 characters or fewer
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 20;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const PASSWORD_RULE_TEXT = `비밀번호는 ${PASSWORD_MIN}자 이상 ${PASSWORD_MAX}자 이하, 영문과 숫자를 모두 포함하고 영문·숫자만 사용할 수 있습니다.`;
const validPassword = (p) =>
  typeof p === 'string' && p.length >= PASSWORD_MIN && p.length <= PASSWORD_MAX &&
  /^[A-Za-z0-9]+$/.test(p) && /[A-Za-z]/.test(p) && /[0-9]/.test(p);

const normalizeEmail = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

// Input without an explicit offset (e.g. "2026-12-20T18:00") is treated as KST (UTC+9).
// The result is always a UTC ISO string (stored as timestamptz).
function parseDueAt(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new HttpError(400, 'dueAt must be an ISO 8601 string or null');
  const s = value.trim();
  const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(s);
  let withZone = s;
  if (!hasOffset) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(s)) throw new HttpError(400, 'dueAt is not a valid date');
    const [date, time = '00:00'] = s.split('T');
    const parts = time.split(':');
    while (parts.length < 3) parts.push('00');
    withZone = `${date}T${parts.join(':')}+09:00`;
  }
  const d = new Date(withZone);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, 'dueAt is not a valid date');
  return d.toISOString();
}

function parseTitle(value) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'title is required');
  return value.trim();
}

function parseTagNames(value) {
  if (!Array.isArray(value)) throw new HttpError(400, 'tags must be an array of strings');
  const names = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw new HttpError(400, 'tags must be an array of strings');
    const name = raw.trim();
    if (!name) continue;
    if ([...name].length > MAX_TAG_LEN) {
      throw new HttpError(400, `tag name must be ${MAX_TAG_LEN} characters or fewer: "${name}"`);
    }
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'invalid id');
  return id;
}

module.exports = {
  MAX_TAG_LEN, PASSWORD_MIN, PASSWORD_MAX, EMAIL_RE, PASSWORD_RULE_TEXT,
  validPassword, normalizeEmail, parseDueAt, parseTitle, parseTagNames, parseId,
};
