import { randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { asCollabServer } from './server-role';
import { adminSql, serverDatabaseUrl } from './test/local';
import { inject } from 'vitest';

const adminDatabaseUrl = inject('adminDatabaseUrl');

/** Logged in as `postgres`, as the hosted server is (only one connection, so reuse shows). */
const admin = postgres(adminDatabaseUrl, { max: 1, onnotice: () => {} });
/** Logged in as `collab_server`, as the local server is. */
const server = postgres(serverDatabaseUrl, { onnotice: () => {} });
afterAll(async () => {
  await admin.end();
  await server.end();
});

const whoAmI = async (sql: postgres.Sql | postgres.TransactionSql) => {
  const [row] = await sql<{ u: string }[]>`select current_user as u`;
  return row?.u;
};

/** A login role with no grant to switch to collab_server; dropped after `use`. */
async function withRoleWithoutGrant<T>(use: (url: string) => Promise<T>): Promise<T> {
  const name = `role_probe_${Date.now()}`;
  const password = randomBytes(16).toString('hex');
  await adminSql.unsafe(`create role ${name} login password '${password}'`);
  const url = new URL(adminDatabaseUrl);
  url.username = name;
  url.password = password;
  try {
    return await use(url.toString());
  } finally {
    await adminSql.unsafe(`drop role ${name}`);
  }
}

describe('asCollabServer', () => {
  it('runs the work as collab_server when logged in as postgres', async () => {
    expect(await asCollabServer(admin, (tx) => whoAmI(tx))).toBe('collab_server');
  });

  it('denies tables inside the call', async () => {
    await expect(
      asCollabServer(admin, (tx) => tx`select 1 from public.documents limit 1`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('allows the content functions', async () => {
    const [row] = await asCollabServer(
      admin,
      (tx) => tx<{ state: Uint8Array | null }[]>`
        select public.fetch_document_content(${randomUUID()}, 'content') as state`,
    );
    expect(row?.state).toBeNull();
  });

  it('leaves the connection as the login role afterwards', async () => {
    await asCollabServer(admin, (tx) => whoAmI(tx));
    expect(await whoAmI(admin)).toBe('postgres');

    const boom = new Error('boom');
    await expect(
      asCollabServer(admin, async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(await whoAmI(admin)).toBe('postgres');
  });

  it('is a no-op for collab_server itself', async () => {
    expect(await asCollabServer(server, (tx) => whoAmI(tx))).toBe('collab_server');
  });

  it('never runs the work when the switch is refused', async () => {
    await withRoleWithoutGrant(async (url) => {
      const sql = postgres(url, { max: 1, onnotice: () => {} });
      const run = vi.fn(async () => 'ran');
      try {
        await expect(asCollabServer(sql, run)).rejects.toMatchObject({ code: '42501' });
        expect(run).not.toHaveBeenCalled();
      } finally {
        await sql.end();
      }
    });
  });
});
