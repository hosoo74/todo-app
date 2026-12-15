const path = require('node:path');
const fs = require('node:fs');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const express = require('express');
const { db, dbPath } = require('./db');

console.log(`DB: ${dbPath}`);
for (const r of db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type DESC, name").all()) {
  console.log(`  ${r.type}: ${r.name}`);
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

app.use('/api/auth', require('./routes/auth').router);
app.use('/api/todos', require('./routes/todos').router);
app.use('/api/tags', require('./routes/tags').router);

// Swagger UI at /api (static assets only match their own filenames, so /api/todos etc. are unaffected)
const swaggerUi = require('swagger-ui-express');
const YAML = require('yaml');
const openapi = YAML.parse(fs.readFileSync(path.join(__dirname, 'openapi.yaml'), 'utf8'));
app.get('/api/openapi.json', (req, res) => res.json(openapi));
const swaggerPage = swaggerUi.setup(openapi, { customSiteTitle: 'Todo API' });
app.use('/api', swaggerUi.serve, (req, res, next) => (req.path === '/' ? swaggerPage(req, res, next) : next()));

app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'internal server error' : err.message, ...(err.code ? { code: err.code } : {}) });
});

app.listen(PORT, () => {
  console.log(`Todo app: http://localhost:${PORT}`);
});
