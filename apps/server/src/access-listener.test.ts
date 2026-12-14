import { createServer, connect as connectTcp, type Server, type Socket } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { startAccessListener, type AccessListener } from './access-listener';
import { adminSql, serverDatabaseUrl } from './test/local';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A free local port, found by listening on 0 and closing again. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Forwards `port` to the local database once started: the database "comes back". */
function databaseProxy(port: number, target: URL): { start(): Promise<void> } {
  const sockets = new Set<Socket>();
  let server: Server | null = null;
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    if (server) await new Promise((resolve) => server!.close(resolve));
  });
  return {
    async start() {
      server = createServer((client) => {
        const upstream = connectTcp(Number(target.port), target.hostname);
        sockets.add(client).add(upstream);
        client.pipe(upstream).pipe(client);
        client.on('error', () => upstream.destroy());
        upstream.on('error', () => client.destroy());
      });
      await new Promise<void>((resolve) => server!.listen(port, '127.0.0.1', resolve));
    },
  };
}

it('a listener that starts while the database is down listens once when it comes back', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const target = new URL(serverDatabaseUrl);
  const port = await freePort();
  const proxy = databaseProxy(port, target);
  const viaProxy = new URL(serverDatabaseUrl);
  viaProxy.port = String(port);

  const onChange = vi.fn();
  const onListen = vi.fn();
  const listener: AccessListener = startAccessListener({
    databaseUrl: viaProxy.toString(),
    onChange,
    onListen,
  });
  cleanups.push(() => listener.stop());

  // Failed attempts (postgres.js retries) while the database is unreachable.
  await new Promise((resolve) => setTimeout(resolve, 600));
  await proxy.start();
  await vi.waitFor(() => expect(onListen).toHaveBeenCalled(), { timeout: 15_000 });

  const documentId = '0190a8c4-0000-7000-8000-000000000001';
  await adminSql`select pg_notify('access_changed', ${documentId})`;
  await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 200));
  // One listener, not one per failed attempt.
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onListen).toHaveBeenCalledTimes(1);
});
