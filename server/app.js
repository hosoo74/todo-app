const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yaml');
const { makeRequireAuth } = require('./session');
const { authRouter } = require('./routes/auth');
const { todosRouter } = require('./routes/todos');
const { tagsRouter } = require('./routes/tags');

// deps = { createAnon, createForUser, config } (injected so tests can use a local Postgres instead of Supabase)
function createApp(deps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const requireAuth = makeRequireAuth(deps);
  app.use('/api/auth', authRouter(deps));
  app.use('/api/todos', todosRouter(requireAuth));
  app.use('/api/tags', tagsRouter(requireAuth));

  // Swagger UI at /api (static assets only match their own filenames, so /api/todos etc. are unaffected)
  const openapi = YAML.parse(fs.readFileSync(path.join(__dirname, 'openapi.yaml'), 'utf8'));
  app.get('/api/openapi.json', (req, res) => res.json(openapi));
  const swaggerPage = swaggerUi.setup(openapi, { customSiteTitle: 'Todo API' });
  app.use('/api', swaggerUi.serve, (req, res, next) => (req.path === '/' ? swaggerPage(req, res, next) : next()));

  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
    const status = err.status || 500;
    if (status >= 500) console.error(err.cause || err);
    res.status(status).json({
      error: status >= 500 && status !== 502 ? 'internal server error' : err.message,
      ...(err.code ? { code: err.code } : {}),
    });
  });

  return app;
}

module.exports = { createApp };
