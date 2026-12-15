const express = require('express');
const { db } = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth);

// The logged-in user's tags with how many of their todos use each one, plus their untagged count.
router.get('/', (req, res) => {
  const uid = req.user.id;
  const tags = db
    .prepare(
      `SELECT t.id, t.name, COUNT(td.id) AS todoCount
       FROM tags t
       LEFT JOIN todo_tags tt ON tt.tag_id = t.id
       LEFT JOIN todos td ON td.id = tt.todo_id AND td.user_id = ?
       WHERE t.user_id = ?
       GROUP BY t.id ORDER BY t.name`
    )
    .all(uid, uid)
    .map((t) => ({ id: t.id, name: t.name, todoCount: Number(t.todoCount) }));
  const { n } = db
    .prepare(
      `SELECT COUNT(*) AS n FROM todos
       WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM todo_tags tt WHERE tt.todo_id = todos.id)`
    )
    .get(uid);
  res.json({ tags, untaggedCount: Number(n) });
});

module.exports = { router };
