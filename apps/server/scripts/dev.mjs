// `pnpm dev` for the server: turns on the local `collab_server` login, then rebuilds with
// Vite on every change and restarts `node dist/main.js` after each build.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const envFile = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

// Mirrors src/local-login.ts (a .mjs file can't import TypeScript); keep the two in step.
const LOCAL_COLLAB_PASSWORD = 'collab-server-local';
const adminUrl =
  process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
if (!['127.0.0.1', 'localhost'].includes(new URL(adminUrl).hostname)) {
  throw new Error('Refusing to change collab_server outside local Supabase');
}
const sql = postgres(adminUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
try {
  await sql.unsafe(`alter role collab_server login password '${LOCAL_COLLAB_PASSWORD}'`);
} catch (cause) {
  throw new Error('Local Supabase is not running. Run: pnpm supabase start', { cause });
} finally {
  await sql.end();
}

let child = null;

function restart() {
  const start = () => {
    child = spawn(process.execPath, ['dist/main.js'], { cwd: root, stdio: 'inherit' });
  };
  if (child === null || child.exitCode !== null) {
    start();
    return;
  }
  child.once('exit', start);
  child.kill('SIGTERM');
}

const watcher = await build({ root, build: { watch: {} } });
watcher.on('event', (event) => {
  if (event.code === 'BUNDLE_END') {
    void event.result?.close();
    restart();
  } else if (event.code === 'ERROR') {
    console.error(event.error);
  }
});

process.once('SIGINT', () => {
  void watcher.close();
  child?.kill('SIGTERM');
});
