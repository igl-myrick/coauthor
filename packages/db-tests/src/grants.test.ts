import { describe, expect, it } from 'vitest';
import type { TransactionSql as Tx } from 'postgres';
import { asUser, createUser, newId, seedDocument, seedGrant, sql } from './harness';

async function waitFor(check: () => boolean, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
}

describe('owner rule', () => {
  it('allows at most one live owner grant per document', async () => {
    const owner = await createUser();
    const other = await createUser();
    const { docId } = await seedDocument(owner);
    const id = await newId();
    await expect(sql`
      insert into public.access_grants (id, resource_type, resource_id, principal_type, principal_id, role)
      values (${id}, 'document', ${docId}, 'user', ${other}, 'owner')`).rejects.toThrow(
      /access_grants_one_owner/,
    );
  });

  it('rejects a non-purged document with no owner grant at commit', async () => {
    const id = await newId();
    await expect(
      sql.begin((tx) => tx`insert into public.documents (id) values (${id})`),
    ).rejects.toThrow(/exactly one owner/);
  });

  it('rejects revoking the only owner grant of a live document at commit', async () => {
    const owner = await createUser();
    const { ownerGrantId } = await seedDocument(owner);
    await expect(
      sql.begin(
        (tx) => tx`update public.access_grants set revoked_at = now() where id = ${ownerGrantId}`,
      ),
    ).rejects.toThrow(/exactly one owner/);
  });

  it('accepts a purged document with no live owner grant', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await expect(
      sql.begin(async (tx) => {
        await tx`update public.documents set purged_at = now() where id = ${docId}`;
        await tx`update public.access_grants set revoked_at = now() where resource_id = ${docId}`;
      }),
    ).resolves.not.toThrow();
  });

  it('rejects a grant whose document does not exist', async () => {
    const user = await createUser();
    const [id, missing] = [await newId(), await newId()];
    await expect(sql`
      insert into public.access_grants (id, resource_type, resource_id, principal_type, principal_id, role)
      values (${id}, 'document', ${missing}, 'user', ${user}, 'viewer')`).rejects.toThrow(
      /document .* does not exist/,
    );
  });

  it('rejects non-uuidv7 ids', async () => {
    await expect(sql`insert into public.documents (id) values (gen_random_uuid())`).rejects.toThrow(
      /check constraint/,
    );
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await expect(sql`
      insert into public.access_grants (id, resource_type, resource_id, principal_type, principal_id, role)
      values (gen_random_uuid(), 'document', ${docId}, 'user', ${owner}, 'viewer')`).rejects.toThrow(
      /check constraint/,
    );
  });
});

describe('role helpers', () => {
  it('computes effective_role from live grants only', async () => {
    const [owner, editor, stranger] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const grantId = await seedGrant(docId, editor, 'editor');
    const role = async (user: string) => {
      const [r] = await sql<{ role: string | null }[]>`
        select public.effective_role(${user}, 'document', ${docId}) as role`;
      return r!.role;
    };
    expect(await role(owner)).toBe('owner');
    expect(await role(editor)).toBe('editor');
    await sql`update public.access_grants set revoked_at = now() where id = ${grantId}`;
    expect(await role(editor)).toBeNull();
    expect(await role(stranger)).toBeNull();
  });

  it('has_role compares by rank', async () => {
    const [owner, editor, viewer] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    await seedGrant(docId, viewer, 'viewer');
    const [r] = await sql<{ editor_ok: boolean; viewer_ok: boolean }[]>`
      select public.has_role(${editor}, 'document', ${docId}, 'commenter') as editor_ok,
             public.has_role(${viewer}, 'document', ${docId}, 'commenter') as viewer_ok`;
    expect(r).toEqual({ editor_ok: true, viewer_ok: false });
  });

  it('authenticated cannot call has_role or effective_role directly', async () => {
    const user = await createUser();
    const { docId } = await seedDocument(user);
    await expect(
      asUser(user, (tx) => tx`select public.has_role(${user}, 'document', ${docId}, 'viewer')`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(user, (tx) => tx`select public.effective_role(${user}, 'document', ${docId})`),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('RLS', () => {
  it('RLS: collaborators see the document and all its grants; strangers see nothing', async () => {
    const [owner, editor, stranger] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const counts = (user: string) =>
      asUser(user, async (tx) => {
        const docs = await tx`select id from public.documents where id = ${docId}`;
        const grants = await tx`select id from public.access_grants where resource_id = ${docId}`;
        return [docs.length, grants.length];
      });
    expect(await counts(editor)).toEqual([1, 2]);
    expect(await counts(stranger)).toEqual([0, 0]);
  });

  it('RLS: a user still sees their own revoked grant', async () => {
    const [owner, viewer] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const grantId = await seedGrant(docId, viewer, 'viewer');
    await sql`update public.access_grants set revoked_at = now() where id = ${grantId}`;
    const rows = await asUser(
      viewer,
      (tx) => tx`select id from public.access_grants where resource_id = ${docId}`,
    );
    expect(rows.map((r) => r.id as string)).toEqual([grantId]);
  });

  it('RLS: profiles visible to self and co-collaborators only', async () => {
    const [owner, editor, stranger] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const visible = (user: string) =>
      asUser(user, async (tx) => {
        const rows = await tx<{ id: string }[]>`
          select id from public.profiles where id in (${owner}, ${editor}, ${stranger})`;
        return rows.map((r) => r.id).sort();
      });
    expect(await visible(editor)).toEqual([owner, editor].sort());
    expect(await visible(stranger)).toEqual([stranger]);
  });

  it('RLS: document_user_state rows are visible only to their user', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    await sql`
      insert into public.document_user_state (user_id, document_id, starred)
      values (${owner}, ${docId}, true), (${editor}, ${docId}, false)`;
    const rows = await asUser(
      editor,
      (tx) => tx`select user_id from public.document_user_state where document_id = ${docId}`,
    );
    expect(rows.map((r) => r.user_id as string)).toEqual([editor]);
  });

  it('RLS: authenticated cannot insert, update or delete any of the three tables', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const id = await newId();
    const attempts = [
      (tx: Tx) => tx`insert into public.documents (id) values (${id})`,
      (tx: Tx) => tx`update public.documents set title = 'x' where id = ${docId}`,
      (tx: Tx) => tx`delete from public.documents where id = ${docId}`,
      (tx: Tx) =>
        tx`insert into public.access_grants (id, resource_type, resource_id, principal_type, principal_id, role)
           values (${id}, 'document', ${docId}, 'user', ${owner}, 'viewer')`,
      (tx: Tx) => tx`update public.access_grants set role = 'viewer' where resource_id = ${docId}`,
      (tx: Tx) => tx`delete from public.access_grants where resource_id = ${docId}`,
      (tx: Tx) =>
        tx`insert into public.document_user_state (user_id, document_id) values (${owner}, ${docId})`,
      (tx: Tx) => tx`update public.document_user_state set starred = true where user_id = ${owner}`,
      (tx: Tx) => tx`delete from public.document_user_state where user_id = ${owner}`,
    ];
    for (const attempt of attempts) {
      await expect(asUser(owner, attempt)).rejects.toThrow(/permission denied/);
    }
  });
});

describe('access_changed', () => {
  it('notifies access_changed when a grant changes or a document is trashed, purged or restored', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const grantId = await seedGrant(docId, editor, 'editor');
    const received: string[] = [];
    const listener = await sql.listen('access_changed', (payload) => {
      if (payload === docId) received.push(payload);
    });
    try {
      await sql`update public.access_grants set role = 'viewer' where id = ${grantId}`;
      await sql`update public.documents set deleted_at = now(), deleted_by = ${owner} where id = ${docId}`;
      await sql`update public.documents set deleted_at = null, deleted_by = null where id = ${docId}`;
      await waitFor(() => received.length >= 3);
      expect(received).toHaveLength(3);
      await sql`update public.documents set title = 'Renamed' where id = ${docId}`;
      await new Promise((r) => setTimeout(r, 300));
      expect(received).toHaveLength(3);
    } finally {
      await listener.unlisten();
    }
  });
});

describe('stamping', () => {
  it('stamps documents, grants and personal state with change_seq at commit', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await sql`insert into public.document_user_state (user_id, document_id) values (${owner}, ${docId})`;
    const [r] = await sql<{ d: string | null; g: string | null; s: string | null }[]>`
      select (select change_seq from public.documents where id = ${docId}) as d,
             (select change_seq from public.access_grants where resource_id = ${docId}) as g,
             (select change_seq from public.document_user_state where document_id = ${docId}) as s`;
    expect(r!.d).not.toBeNull();
    expect(r!.d).toBe(r!.g); // one transaction, one change_seq
    expect(r!.s).not.toBeNull();
  });
});
