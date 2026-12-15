const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dbPath = path.resolve(__dirname, '..', process.env.DB_PATH || './todo.db');
const db = new DatabaseSync(dbPath);

db.exec('PRAGMA journal_mode = WAL');

// All date/time columns are stored as UTC ISO 8601 strings (e.g. 2026-12-20T09:00:00.000Z).
db.exec(`
  CREATE TABLE IF NOT EXISTS todos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    is_done    INTEGER NOT NULL DEFAULT 0 CHECK (is_done IN (0, 1)),
    due_at     TEXT,
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tags (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name VARCHAR(255) NOT NULL CHECK (length(name) <= 255)
  );

  -- Relation by plain indexes only: no PK, no FK constraints.
  CREATE TABLE IF NOT EXISTS todo_tags (
    todo_id INTEGER NOT NULL,
    tag_id  INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_todos_due_at ON todos (due_at);
  CREATE INDEX IF NOT EXISTS idx_tags_name ON tags (name);
  CREATE INDEX IF NOT EXISTS idx_todo_tags_tag_id ON todo_tags (tag_id);
  CREATE UNIQUE INDEX IF NOT EXISTS ux_todo_tags_todo_id_tag_id ON todo_tags (todo_id, tag_id);
`);

// ---- users / sessions (added after the first version; migration keeps existing rows) ----
// password_hash = SHA-256(password_salt + ":" + password), hex. The salt is random per user,
// so the same password under different emails never produces the same hash.
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         VARCHAR(255) NOT NULL CHECK (length(email) <= 255),
    password_salt CHAR(32)     NOT NULL,
    password_hash CHAR(64)     NOT NULL,
    created_at    TEXT         NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash CHAR(64) PRIMARY KEY,
    user_id    INTEGER  NOT NULL,
    created_at TEXT     NOT NULL,
    expires_at TEXT     NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email ON users (email);
  CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);
`);

function addColumnIfMissing(table, column, ddl) {
  const has = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
// Nullable on purpose: rows created before accounts existed have no owner until the first user signs up.
addColumnIfMissing('todos', 'user_id', 'INTEGER');
addColumnIfMissing('tags', 'user_id', 'INTEGER');
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_todos_user_id ON todos (user_id);
  CREATE INDEX IF NOT EXISTS idx_tags_user_id ON tags (user_id);
`);

module.exports = { db, dbPath };
