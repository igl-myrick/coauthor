import { expect, test } from 'vitest';
import { startServer } from './main';
import { serverDatabaseUrl, supabaseUrl } from './test/local';

/** Resolves true if a WebSocket to `url` opens, false if it errors or closes first. */
function opens(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url);
    socket.addEventListener('open', () => {
      socket.close();
      resolve(true);
    });
    socket.addEventListener('error', () => {
      resolve(false);
    });
  });
}

test('the start script listens on the configured port and stops', async () => {
  const server = await startServer({
    DATABASE_URL: serverDatabaseUrl,
    SUPABASE_URL: supabaseUrl,
    PORT: '0',
  });
  expect(server.port).toBeGreaterThan(0);
  expect(await opens(`ws://127.0.0.1:${server.port}`)).toBe(true);

  await server.stop();
  expect(await opens(`ws://127.0.0.1:${server.port}`)).toBe(false);
});
