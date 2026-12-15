const express = require('express');
const { HttpError, fromDbError } = require('../errors');
const V = require('../validate');

// Every call uses req.db: a Supabase client carrying the logged-in user's JWT, so RLS decides what is visible.
// There is no user_id filter to forget here, and no key that could bypass RLS.
async function rpc(req, fn, args) {
  const { data, error } = await req.db.rpc(fn, args);
  if (error) throw fromDbError(error);
  return data;
}

function todosRouter(requireAuth) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const q = req.query;
    const todos = await rpc(req, 'list_todos', {
      p_q: typeof q.q === 'string' && q.q.trim() ? q.q.trim() : null,
      p_tag: typeof q.tag === 'string' && q.tag.trim() ? q.tag.trim() : null,
      p_untagged: q.untagged === 'true',
      p_done: q.done === 'true' ? true : q.done === 'false' ? false : null,
    });
    res.json(todos);
  });

  router.get('/:id', async (req, res) => {
    const todo = await rpc(req, 'get_todo', { p_id: V.parseId(req.params.id) });
    if (!todo) throw new HttpError(404, 'todo not found');
    res.json(todo);
  });

  router.post('/', async (req, res) => {
    const body = req.body || {};
    const title = V.parseTitle(body.title);
    const dueAt = body.dueAt === undefined ? null : V.parseDueAt(body.dueAt);
    const tags = body.tags === undefined ? [] : V.parseTagNames(body.tags);
    // the owner is never taken from the request: Postgres fills user_id with auth.uid()
    res.status(201).json(await rpc(req, 'create_todo', { p_title: title, p_due_at: dueAt, p_tags: tags }));
  });

  router.patch('/:id', async (req, res) => {
    const id = V.parseId(req.params.id);
    const body = req.body || {};
    const patch = {};
    if (body.title !== undefined) patch.title = V.parseTitle(body.title);
    if (body.dueAt !== undefined) patch.dueAt = V.parseDueAt(body.dueAt);
    if (body.isDone !== undefined) {
      if (typeof body.isDone !== 'boolean') throw new HttpError(400, 'isDone must be a boolean');
      patch.isDone = body.isDone;
    }
    if (body.tags !== undefined) patch.tags = V.parseTagNames(body.tags);
    const todo = await rpc(req, 'update_todo', { p_id: id, p_patch: patch });
    if (!todo) throw new HttpError(404, 'todo not found');
    res.json(todo);
  });

  router.delete('/:id', async (req, res) => {
    const deleted = await rpc(req, 'delete_todo', { p_id: V.parseId(req.params.id) });
    if (!deleted) throw new HttpError(404, 'todo not found');
    res.status(204).end();
  });

  return router;
}

module.exports = { todosRouter };
