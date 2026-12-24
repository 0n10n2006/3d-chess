import path from 'node:path';
import pg from 'pg';
import { createApp } from './app.ts';
import { errorText, MemoryStore, SqlStore, type Store } from './store.ts';
import { Turn } from './turn.ts';

const url = process.env.DATABASE_URL;
let pool: pg.Pool | null = null, store: Store;
if (url) {
  pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5000, query_timeout: 10_000 });
  pool.on('error', (e) => console.error('database connection lost:', errorText(e)));
  store = new SqlStore(pool);
} else {
  console.log('No DATABASE_URL: games are kept in memory only.');
  store = new MemoryStore();
}

// The database may still be starting when we are.
for (let tries = 1; ; tries++) {
  try { await store.init(); break; } catch (e) {
    console.error(`database not ready (${tries}):`, errorText(e));
    if (tries >= 10) process.exit(1);
    await new Promise((ok) => setTimeout(ok, 2000));
  }
}

// Hosts start the new server before stopping the old one. Until it is our turn we serve pages and refuse players.
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await app.close();
  await turn?.release(); // after the games are saved, never before
  await pool?.end().catch(() => {});
  process.exit(0);
};
const turn = url ? new Turn(() => new pg.Client({ connectionString: url, keepAlive: true, connectionTimeoutMillis: 5000 }), () => void stop()) : null;
const app = await createApp({ store, dist: path.join(import.meta.dirname, '..', 'dist'), standby: !!turn, onKnock: () => turn?.ask() });
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void stop());
const port = await app.listen(Number(process.env.PORT || 8080));
console.log(`Listening on ${port}`);
if (turn) {
  await turn.take();
  if (!stopping) await app.start();
  console.log('Open for players');
}
