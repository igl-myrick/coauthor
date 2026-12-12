import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { DatabaseCheckError } from './database-check';
import { startServer, type RunningServer } from './main';
import { ServerRoleError } from './server-role';
import { SigningKeyCheckError } from './signing-keys';
import { startJwksServer } from './test/jwks-server';
import { adminSql, serverDatabaseUrl, supabaseUrl, withRoleWithoutGrant } from './test/local';

/** Backends that ran the startup check's LISTEN or UNLISTEN and are still connected. */
async function checkBackends(): Promise<number> {
  const [row] = await adminSql<[{ count: number }]>`
    select count(*)::int as count from pg_stat_activity
    where usename = 'collab_server' and query ilike '%listen%collab_startup_check%'`;
  return row?.count ?? 0;
}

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

// Render's health check (render.yaml `healthCheckPath: /`).
test('answers a plain HTTP GET on / with 200', async () => {
  const server = await startServer({
    DATABASE_URL: serverDatabaseUrl,
    SUPABASE_URL: supabaseUrl,
    PORT: '0',
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(response.status).toBe(200);
  } finally {
    await server.stop();
  }
});

test('the start script fails before listening when the database is unreachable', async () => {
  await expect(
    startServer({
      DATABASE_URL: 'postgresql://collab_server:x@127.0.0.1:1/postgres',
      SUPABASE_URL: supabaseUrl,
      PORT: '0',
    }),
  ).rejects.toBeInstanceOf(DatabaseCheckError);
});

/** A port nothing listens on right now. */
async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

test('the start script reports the signing keys it found', async () => {
  const server = await startServer({
    DATABASE_URL: serverDatabaseUrl,
    SUPABASE_URL: supabaseUrl,
    PORT: '0',
  });
  try {
    expect(server.signingKeys).toBeGreaterThanOrEqual(1);
  } finally {
    await server.stop();
  }
});

test('the start script fails before listening when the project serves no signing keys', async () => {
  const jwks = await startJwksServer(200, '{"keys":[]}');
  const port = await freePort();
  try {
    await expect(
      startServer({ DATABASE_URL: serverDatabaseUrl, SUPABASE_URL: jwks.base, PORT: String(port) }),
    ).rejects.toBeInstanceOf(SigningKeyCheckError);
    expect(await opens(`ws://127.0.0.1:${port}`)).toBe(false);
    await expect.poll(checkBackends, { timeout: 2000 }).toBe(0);
  } finally {
    await jwks.close();
  }
});

test("the start script's database check leaves no connection open", async () => {
  const server = await startServer({
    DATABASE_URL: serverDatabaseUrl,
    SUPABASE_URL: supabaseUrl,
    PORT: '0',
  });
  try {
    // A closed backend leaves pg_stat_activity shortly after it disconnects.
    await expect.poll(checkBackends, { timeout: 2000 }).toBe(0);
  } finally {
    await server.stop();
  }
});

test("the start script fails before listening when queries can't run as collab_server", async () => {
  await withRoleWithoutGrant(async (url) => {
    const port = await freePort();
    const result = await startServer({
      DATABASE_URL: url,
      SUPABASE_URL: supabaseUrl,
      PORT: String(port),
    }).then(
      (server) => server,
      (error: unknown) => error,
    );
    // If the check ever stops refusing, stop the server so the test fails instead of hanging.
    if (!(result instanceof Error)) await (result as RunningServer).stop();
    expect(result).toBeInstanceOf(ServerRoleError);
    expect(await opens(`ws://127.0.0.1:${port}`)).toBe(false);
  });
});
