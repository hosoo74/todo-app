const path = require('node:path');
const fs = require('node:fs');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { readConfig, createFactories } = require('./supabase');
const { createApp } = require('./app');

let config;
try {
  config = readConfig();
} catch (e) {
  console.error('\n[설정 오류] ' + e.message + '\n');
  process.exit(1);
}

const app = createApp({ ...createFactories(config), config });
const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  console.log(`Todo app: http://localhost:${PORT}  (DB: Supabase ${new URL(config.url).host})`);
});
