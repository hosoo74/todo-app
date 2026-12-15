const express = require('express');
const { db } = require('../db');
const { HttpError, requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth); // every todo belongs to the logged-in user (req.user.id)

const MAX_TAG_LEN = 10; // tag names: 10 characters or fewer (DB column is still VARCHAR(255))

const nowUtc =() => new Date().toISOString();

// Input without an explicit offset (e.g. "2026-12-20T18:00") is treated as KST (UTC+9).
// Stored value is always UTC ISO 8601.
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

function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function setTags(userId, todoId, names) {
  db.prepare('DELETE FROM todo_tags WHERE todo_id = ?').run(todoId);
  for (const name of names) {
    // tags are per user: the same name used by two users is two separate tags
    let tag = db.prepare('SELECT id FROM tags WHERE user_id = ? AND name = ? ORDER BY id LIMIT 1').get(userId, name);
    if (!tag) {
      const r = db.prepare('INSERT INTO tags (name, user_id) VALUES (?, ?)').run(name, userId);
      tag = { id: Number(r.lastInsertRowid) };
    }
    db.prepare('INSERT OR IGNORE INTO todo_tags (todo_id, tag_id) VALUES (?, ?)').run(todoId, tag.id);
  }
}

function loadTodos(rows) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => '?').join(',');
  const tagRows = db
    .prepare(
      `SELECT tt.todo_id, t.id, t.name FROM todo_tags tt JOIN tags t ON t.id = tt.tag_id
       WHERE tt.todo_id IN (${marks}) ORDER BY t.name`
    )
    .all(...ids);
  const byTodo = new Map();
  for (const t of tagRows) {
    if (!byTodo.has(t.todo_id)) byTodo.set(t.todo_id, []);
    byTodo.get(t.todo_id).push({ id: t.id, name: t.name });
  }
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    isDone: r.is_done === 1,
    dueAt: r.due_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    tags: byTodo.get(r.id) || [],
  }));
}

function getTodo(userId, id) {
  const row = db.prepare('SELECT * FROM todos WHERE id = ? AND user_id = ?').get(id, userId);
  return row ? loadTodos([row])[0] : null;
}

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'invalid id');
  return id;
}

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

// List: due soonest first, no due date last, finished items after unfinished.
router.get('/', (req, res) => {
  const where = ['todos.user_id = ?'];
  const params = [req.user.id];

  if (typeof req.query.q === 'string' && req.query.q.trim()) {
    where.push("todos.title LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(req.query.q.trim())}%`);
  }
  if (req.query.untagged === 'true') {
    where.push('NOT EXISTS (SELECT 1 FROM todo_tags tt WHERE tt.todo_id = todos.id)');
  } else if (typeof req.query.tag === 'string' && req.query.tag.trim()) {
    where.push(
      `EXISTS (SELECT 1 FROM todo_tags tt JOIN tags t ON t.id = tt.tag_id
               WHERE tt.todo_id = todos.id AND t.user_id = ? AND t.name = ?)`
    );
    params.push(req.user.id, req.query.tag.trim());
  }
  if (req.query.done === 'true' || req.query.done === 'false') {
    where.push('todos.is_done = ?');
    params.push(req.query.done === 'true' ? 1 : 0);
  }

  const sql = `SELECT * FROM todos
    WHERE ${where.join(' AND ')}
    ORDER BY is_done ASC, (due_at IS NULL) ASC, due_at ASC, id ASC`;
  res.json(loadTodos(db.prepare(sql).all(...params)));
});

router.get('/:id', (req, res) => {
  const todo = getTodo(req.user.id, parseId(req.params.id));
  if (!todo) throw new HttpError(404, 'todo not found');
  res.json(todo);
});

router.post('/', (req, res) => {
  const body = req.body || {};
  const title = parseTitle(body.title);
  const dueAt = body.dueAt === undefined ? null : parseDueAt(body.dueAt);
  const tags = body.tags === undefined ? [] : parseTagNames(body.tags);
  const now = nowUtc();

  const id = transaction(() => {
    const r = db
      .prepare('INSERT INTO todos (title, is_done, due_at, created_at, updated_at, user_id) VALUES (?, 0, ?, ?, ?, ?)')
      .run(title, dueAt, now, now, req.user.id);
    const todoId = Number(r.lastInsertRowid);
    setTags(req.user.id, todoId, tags);
    return todoId;
  });
  res.status(201).json(getTodo(req.user.id, id));
});

router.patch('/:id', (req, res) => {
  const id = parseId(req.params.id);
  const current = db.prepare('SELECT * FROM todos WHERE id = ? AND user_id = ?').get(id, req.user.id);
  if (!current) throw new HttpError(404, 'todo not found');
  const body = req.body || {};

  const title = body.title === undefined ? current.title : parseTitle(body.title);
  const dueAt = body.dueAt === undefined ? current.due_at : parseDueAt(body.dueAt);
  let isDone = current.is_done;
  if (body.isDone !== undefined) {
    if (typeof body.isDone !== 'boolean') throw new HttpError(400, 'isDone must be a boolean');
    isDone = body.isDone ? 1 : 0;
  }
  const tags = body.tags === undefined ? null : parseTagNames(body.tags);

  transaction(() => {
    db.prepare('UPDATE todos SET title = ?, is_done = ?, due_at = ?, updated_at = ? WHERE id = ?').run(
      title,
      isDone,
      dueAt,
      nowUtc(),
      id
    );
    if (tags) setTags(req.user.id, id, tags);
  });
  res.json(getTodo(req.user.id, id));
});

// No FK/cascade in the schema, so the link rows are removed here.
router.delete('/:id', (req, res) => {
  const id = parseId(req.params.id);
  const found = transaction(() => {
    if (!db.prepare('SELECT 1 FROM todos WHERE id = ? AND user_id = ?').get(id, req.user.id)) return false;
    db.prepare('DELETE FROM todo_tags WHERE todo_id = ?').run(id);
    return db.prepare('DELETE FROM todos WHERE id = ? AND user_id = ?').run(id, req.user.id).changes > 0;
  });
  if (!found) throw new HttpError(404, 'todo not found');
  res.status(204).end();
});

module.exports = { router, HttpError };
