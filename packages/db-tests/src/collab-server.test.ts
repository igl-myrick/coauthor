// The collaboration server's database role and its one fact-returning function
// (docs/superpowers/specs/2026-12-07-server-core-design.md).
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { asAnon, asUser, createUser, rolledBack, seedDocument, seedGrant, sql } from './harness';
import { trash } from './mutations';
import { deleteAccountData } from './rpcs';

type Facts = {
  profile_live: boolean;
  document_exists: boolean;
  deleted_at: Date | null;
  purged_at: Date | null;
  role: string | null;
};

async function facts(userId: string, docId: string): Promise<Facts> {
  const rows = await sql<Facts[]>`select * from public.collab_access(${userId}, ${docId})`;
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/** Runs `fn` as `collab_server` in a transaction that is rolled back. */
function asCollabServer<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return rolledBack(async (tx) => {
    // `postgres` created the role, so it holds ADMIN on it but not SET (Postgres 16+).
    // Granted inside the rolled-back transaction, so nothing outlives the test.
    await tx`grant collab_server to postgres with set true`;
    await tx`set local role collab_server`;
    return fn(tx);
  });
}

/** The error `fn` rejects with, as `collab_server`, with its savepoint rolled back. */
async function deniedAs(query: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<string> {
  return asCollabServer(async (tx) => {
    try {
      await tx.savepoint((sp) => query(sp));
    } catch (e) {
      return (e as Error).message;
    }
    return 'allowed';
  });
}

describe('collab_access', () => {
  it('facts for an owner of a live document', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    expect(await facts(owner, docId)).toEqual({
      profile_live: true,
      document_exists: true,
      deleted_at: null,
      purged_at: null,
      role: 'owner',
    });
  });

  it('facts for an editor, and for a user with no grant', async () => {
    const owner = await createUser();
    const editor = await createUser();
    const stranger = await createUser();
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    expect((await facts(editor, docId)).role).toBe('editor');
    const s = await facts(stranger, docId);
    expect(s.role).toBeNull();
    expect(s.document_exists).toBe(true);
    expect(s.profile_live).toBe(true);
  });

  it('facts for a trashed and a purged document', async () => {
    const owner = await createUser();
    const trashed = await seedDocument(owner);
    const purged = await seedDocument(owner);
    await trash(owner, trashed.docId);
    const t = await facts(owner, trashed.docId);
    expect(t.deleted_at).toBeInstanceOf(Date);
    expect(t.purged_at).toBeNull();
    expect(t.role).toBe('owner');

    await trash(owner, purged.docId);
    await sql`select public.purge_document(${purged.docId})`;
    const p = await facts(owner, purged.docId);
    expect(p.document_exists).toBe(true);
    expect(p.purged_at).toBeInstanceOf(Date);
  });

  it('facts for a missing document', async () => {
    const user = await createUser();
    expect(await facts(user, randomUUID())).toEqual({
      profile_live: true,
      document_exists: false,
      deleted_at: null,
      purged_at: null,
      role: null,
    });
  });

  it('facts for a tombstoned profile', async () => {
    const owner = await createUser();
    const viewer = await createUser();
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, viewer, 'viewer');
    await deleteAccountData(viewer);
    expect((await facts(viewer, docId)).profile_live).toBe(false);
  });

  it('facts for a user with no profile row', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const f = await facts(randomUUID(), docId);
    expect(f.profile_live).toBe(false);
    expect(f.role).toBeNull();
  });
});

describe('collab_server privileges', () => {
  it('collab_server can run its three functions', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const result = await asCollabServer(async (tx) => {
      const [a] = await tx<{ role: string }[]>`
        select role from public.collab_access(${owner}, ${docId})`;
      const [w] = await tx<{ wrote: boolean }[]>`
        select public.store_document_content(${docId}, 'content', ${Buffer.from([7])}) as wrote`;
      const [f] = await tx<{ s: Buffer }[]>`
        select public.fetch_document_content(${docId}, 'content') as s`;
      return { role: a!.role, wrote: w!.wrote, state: Buffer.from(f!.s) };
    });
    expect(result).toEqual({ role: 'owner', wrote: true, state: Buffer.from([7]) });
  });

  it('collab_server cannot read tables', async () => {
    for (const table of ['documents', 'profiles', 'access_grants', 'document_content']) {
      // The names are the fixed list above.
      const message = await deniedAs((tx) => tx.unsafe(`select 1 from public.${table} limit 1`));
      expect(message, table).toMatch(/permission denied/);
    }
  });

  it('collab_server cannot call other functions', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    expect(await deniedAs((tx) => tx`select public.apply_mutations('[]'::jsonb)`)).toMatch(
      /permission denied/,
    );
    expect(await deniedAs((tx) => tx`select public.touch_content_edited(${docId})`)).toMatch(
      /permission denied/,
    );
    expect(
      await deniedAs((tx) => tx`select public.effective_role(${owner}, 'document', ${docId})`),
    ).toMatch(/permission denied/);
  });

  it('anon and authenticated cannot call collab_access', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await expect(
      asAnon((tx) => tx`select * from public.collab_access(${owner}, ${docId})`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(owner, (tx) => tx`select * from public.collab_access(${owner}, ${docId})`),
    ).rejects.toThrow(/permission denied/);
  });
});
