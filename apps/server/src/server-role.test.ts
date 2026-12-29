import { randomUUID } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import postgres from 'postgres';
import { afterAll, describe, expect, inject, it, vi } from 'vitest';
import { asCollabServer, checkServerRole, ServerRoleError } from './server-role';
import { serverDatabaseUrl, withRoleWithoutGrant } from './test/local';

const adminDatabaseUrl = inject('adminDatabaseUrl');

/** Logged in as `postgres`, as the hosted server is (only one connection, so reuse shows). */
const admin = postgres(adminDatabaseUrl, { max: 1, onnotice: () => {} });
/** Logged in as `collab_server`, as the local server is. */
const server = postgres(serverDatabaseUrl, { onnotice: () => {} });
afterAll(async () => {
  await admin.end();
  // A pool that lost a connection during a query never ends by itself.
  await server.end({ timeout: 1 });
});

const whoAmI = async (sql: postgres.Sql | postgres.TransactionSql) => {
  const [row] = await sql<{ u: string }[]>`select current_user as u`;
  return row?.u;
};

describe('asCollabServer', () => {
  it('runs the work as collab_server when logged in as postgres', async () => {
    expect(await asCollabServer(admin, (tx) => whoAmI(tx))).toBe('collab_server');
  });

  it('denies tables inside the call', async () => {
    await expect(
      asCollabServer(admin, (tx) => tx`select 1 from public.documents limit 1`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('allows the three functions', async () => {
    const doc = randomUUID();
    const [access] = await asCollabServer(
      admin,
      (tx) => tx<{ document_exists: boolean }[]>`
        select * from public.collab_access(${randomUUID()}, ${doc})`,
    );
    expect(access?.document_exists).toBe(false);

    const [fetched] = await asCollabServer(
      admin,
      (tx) => tx<{ state: Uint8Array | null }[]>`
        select public.fetch_document_content(${doc}, 'content') as state`,
    );
    expect(fetched?.state).toBeNull();

    // No such document, so the database stores nothing; the call itself must be allowed.
    await expect(
      asCollabServer(
        admin,
        (tx) => tx`select public.store_document_content(${doc}, 'content', ${Buffer.from([0])})`,
      ),
    ).resolves.toBeDefined();
  });

  it('leaves the connection as the login role afterwards', async () => {
    await asCollabServer(admin, (tx) => whoAmI(tx));
    expect(await whoAmI(admin)).toBe('postgres');

    const boom = new Error('boom');
    await expect(
      asCollabServer(admin, () => {
        return Promise.reject(boom);
      }),
    ).rejects.toBe(boom);
    expect(await whoAmI(admin)).toBe('postgres');
  });

  // Vitest fails the run on the uncaught error postgres.js throws without the guard.
  it.each(['during a query', 'between the last query and the commit'])(
    'a connection lost %s only fails the call',
    async (when) => {
      let pid = 0;
      let finish = () => {};
      const finished = new Promise<void>((resolve) => (finish = resolve));
      const call = asCollabServer(server, async (tx) => {
        const [row] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
        pid = row!.pid;
        if (when === 'during a query') await tx`select pg_sleep(20)`;
        else await finished;
      });
      const failed = expect(call).rejects.toMatchObject({ code: 'CONNECTION_CLOSED' });
      await vi.waitFor(() => expect(pid).not.toBe(0));
      await admin`select pg_terminate_backend(${pid})`;
      await failed;
      finish();
      // The pool goes on, and any uncaught error has had a round trip to show. Waited for, as
      // postgres.js can report the loss once more to the next call on that connection.
      await vi.waitFor(async () =>
        expect(await asCollabServer(server, (tx) => whoAmI(tx))).toBe('collab_server'),
      );
    },
  );

  it('a connection that is reset only fails the call', async () => {
    // Postgres itself only ever closes cleanly, so this stands between it and the pool.
    const target = new URL(serverDatabaseUrl);
    const sockets = new Set<Socket>();
    const proxy = createServer((socket) => {
      const upstream = connect(Number(target.port), target.hostname);
      sockets.add(socket);
      for (const end of [socket, upstream]) end.on('error', () => {});
      socket.on('close', () => {
        sockets.delete(socket);
        upstream.destroy();
      });
      upstream.on('close', () => socket.destroy());
      socket.pipe(upstream).pipe(socket);
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const url = new URL(serverDatabaseUrl);
    url.hostname = '127.0.0.1';
    url.port = String((proxy.address() as AddressInfo).port);
    const pool = postgres(url.toString(), { max: 1, onnotice: () => {} });
    try {
      let querying = false;
      const call = asCollabServer(pool, async (tx) => {
        await whoAmI(tx);
        querying = true;
        await tx`select pg_sleep(20)`;
      });
      const failed = expect(call).rejects.toThrow();
      await vi.waitFor(() => expect(querying).toBe(true));
      expect(sockets.size).toBe(1);
      for (const socket of sockets) socket.resetAndDestroy();
      await failed;
      // As above, the next call may still report the loss; one that hangs fails the test.
      await vi.waitFor(async () =>
        expect(await asCollabServer(pool, (tx) => whoAmI(tx))).toBe('collab_server'),
      );
    } finally {
      await pool.end({ timeout: 1 });
      for (const socket of sockets) socket.destroy();
      proxy.close();
    }
  });

  it('is a no-op for collab_server itself', async () => {
    expect(await asCollabServer(server, (tx) => whoAmI(tx))).toBe('collab_server');
  });

  it('never runs the work when the switch is refused', async () => {
    await withRoleWithoutGrant(async (url) => {
      const sql = postgres(url, { max: 1, onnotice: () => {} });
      const run = vi.fn(() => Promise.resolve('ran'));
      try {
        await expect(asCollabServer(sql, run)).rejects.toMatchObject({ code: '42501' });
        expect(run).not.toHaveBeenCalled();
      } finally {
        await sql.end();
      }
    });
  });
});

describe('checkServerRole', () => {
  it('passes when logged in as postgres or as collab_server', async () => {
    await expect(checkServerRole(admin)).resolves.toBeUndefined();
    await expect(checkServerRole(server)).resolves.toBeUndefined();
  });

  it('fails with ServerRoleError for a role without the grant', async () => {
    await withRoleWithoutGrant(async (url) => {
      const sql = postgres(url, { max: 1, onnotice: () => {} });
      try {
        const error: unknown = await checkServerRole(sql).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServerRoleError);
        const message = (error as Error).message;
        expect(message).toMatch(/^Role check failed: .*permission denied/);
        expect(message).not.toContain(new URL(url).password);
      } finally {
        await sql.end();
      }
    });
  });
});
