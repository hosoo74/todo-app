// Demo only: runs the real app on an in-memory Postgres with an imitated Supabase Auth.
// Lets you click through the screens without a Supabase project. Data is lost when you stop it.
//   node test/serve-fake.js [port]
const { createFake } = require('./fake-supabase');
const { createApp } = require('../server/app');

(async () => {
  const fake = await createFake();
  const port = Number(process.argv[2]) || 3102;
  createApp({ createAnon: fake.createAnon, createForUser: fake.createForUser, config: fake.config }).listen(port, () => {
    console.log(`DEMO (in-memory, not Supabase): http://localhost:${port}`);
  });
})();
