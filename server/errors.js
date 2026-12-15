class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code; // optional machine-readable reason the screen can react to
  }
}

// Turn a supabase-js / PostgREST error into an HttpError without leaking internals.
function fromDbError(error) {
  const code = error?.code;
  if (code === '42501') return new HttpError(403, 'not allowed'); // RLS / privilege violation
  if (code === '22P02' || code === '22007' || code === '22008') return new HttpError(400, 'invalid input');
  if (code === 'PGRST301' || code === 'PGRST303') return new HttpError(401, 'login required'); // JWT expired/invalid
  const e = new HttpError(500, 'internal server error');
  e.cause = error;
  return e;
}

module.exports = { HttpError, fromDbError };
