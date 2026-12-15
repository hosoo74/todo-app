const express = require('express');
const { fromDbError } = require('../errors');

// The logged-in user's tags with usage counts, plus their untagged-todo count (RLS limits it to their own rows).
function tagsRouter(requireAuth) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const { data, error } = await req.db.rpc('list_tags');
    if (error) throw fromDbError(error);
    res.json(data);
  });

  return router;
}

module.exports = { tagsRouter };
