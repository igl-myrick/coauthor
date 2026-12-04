import { describe, expect, it } from 'vitest';
import { asAnon, createUser, newId, seedDocument, seedGrant, sql } from './harness';
import type { PullPage, Role } from '@coauthor/shared';
import { applyAs, currentCursor, mutation, pullAllAs, pullAs } from './mutations';

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

async function page(userId: string, cursor: number, limit?: number): Promise<PullPage> {
  const p = await pullAs(userId, cursor, limit);
  if ('reset_required' in p) throw new Error('unexpected reset_required');
  return p;
}

async function grantSet(
  owner: string,
  docId: string,
  user: string,
  role: Exclude<Role, 'owner'> = 'editor',
) {
  const [r] = await applyAs(owner, [
    await mutation('grant.set', { id: await newId(), resourceId: docId, principalId: user, role }),
  ]);
  expect(r!.status).toBe('applied');
}

describe('pull_changes', () => {
  it("a full pull from 0 returns the caller's documents, all their grants, own state and collaborators' profiles", async () => {
    const [owner, editor, stranger] = [await createUser(), await createUser(), await createUser()];
    const { docId, ownerGrantId } = await seedDocument(owner);
    const editorGrant = await seedGrant(docId, editor, 'editor');
    const other = await seedDocument(stranger);
    await sql`insert into public.document_user_state (user_id, document_id) values (${editor}, ${docId}), (${owner}, ${docId})`;
    const p = await pullAllAs(editor, 0);
    expect(ids(p.documents)).toEqual([docId]);
    expect(ids(p.grants)).toEqual([ownerGrantId, editorGrant].sort());
    expect(p.user_state.map((s) => s.user_id)).toEqual([editor]);
    expect(ids(p.profiles)).toEqual([owner, editor].sort());
    expect(ids(p.documents)).not.toContain(other.docId);
    expect(p.removed).toEqual([]);
  });

  it('a new share sends the full document and all its grants even though their change_seq is older than the cursor', async () => {
    const [owner, friend] = [await createUser(), await createUser()];
    const { docId, ownerGrantId } = await seedDocument(owner);
    const cursor = await currentCursor();
    await grantSet(owner, docId, friend);
    const p = await page(friend, cursor);
    expect(ids(p.documents)).toEqual([docId]);
    expect(p.grants.map((g) => g.id)).toContain(ownerGrantId);
    expect(p.grants).toHaveLength(2);
  });

  it('sends the profile of a newly added collaborator even if the profile change_seq is older than the cursor', async () => {
    const [owner, editor, newcomer] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const cursor = await currentCursor();
    await grantSet(owner, docId, newcomer, 'viewer');
    const p = await page(editor, cursor);
    expect(ids(p.profiles)).toContain(newcomer);
  });

  it('a collaborator renaming themselves reaches the client even when nothing else changed', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const cursor = await currentCursor();
    await sql`update auth.users set raw_user_meta_data = '{"full_name":"Renamed"}' where id = ${owner}`;
    const p = await page(editor, cursor);
    expect(p.profiles).toEqual([expect.objectContaining({ id: owner, display_name: 'Renamed' })]);
    expect(p.cursor).toBeGreaterThan(cursor);
    expect(p.has_more).toBe(false);
  });

  it('a revoke puts the document in removed for the revoked user, and sends the revoked grant', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const grantId = await seedGrant(docId, editor, 'editor');
    const cursor = await currentCursor();
    await applyAs(owner, [
      await mutation('grant.revoke', { resourceId: docId, principalId: editor }),
    ]);
    const p = await page(editor, cursor);
    expect(p.removed).toEqual([docId]);
    expect(p.grants).toEqual([expect.objectContaining({ id: grantId })]);
    expect(p.grants[0]!.revoked_at).not.toBeNull();
    // the owner sees the revoked grant too, without a removal
    const o = await page(owner, cursor);
    expect(o.removed).toEqual([]);
    expect(ids(o.grants)).toEqual([grantId]);
  });

  it('leave puts the document in removed for the leaver', async () => {
    const [owner, viewer] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, viewer, 'viewer');
    const cursor = await currentCursor();
    await applyAs(viewer, [await mutation('grant.leave', { resourceId: docId })]);
    expect((await page(viewer, cursor)).removed).toEqual([docId]);
  });

  it('trash sends the document row with deleted_at; restore sends it cleared', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const c1 = await currentCursor();
    await applyAs(owner, [await mutation('document.trash', { id: docId })]);
    const trashed = await page(editor, c1);
    expect(trashed.documents).toEqual([expect.objectContaining({ id: docId })]);
    expect(trashed.documents[0]!.deleted_at).not.toBeNull();
    const c2 = trashed.cursor;
    await applyAs(owner, [await mutation('document.restore', { id: docId })]);
    const restored = await page(editor, c2);
    expect(restored.documents).toEqual([expect.objectContaining({ id: docId, deleted_at: null })]);
  });

  it('purge puts the document in removed for every former collaborator', async () => {
    const [owner, editor, viewer] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    await seedGrant(docId, viewer, 'viewer');
    const cursor = await currentCursor();
    await applyAs(owner, [await mutation('document.trash', { id: docId })]);
    await applyAs(owner, [await mutation('document.purge', { id: docId })]);
    for (const user of [owner, editor, viewer]) {
      expect((await pullAllAs(user, cursor)).removed).toEqual([docId]);
    }
  });

  it('ownership transfer sends both changed grants to every collaborator', async () => {
    const [owner, editor, viewer] = [await createUser(), await createUser(), await createUser()];
    const { docId, ownerGrantId } = await seedDocument(owner);
    const editorGrant = await seedGrant(docId, editor, 'editor');
    await seedGrant(docId, viewer, 'viewer');
    const cursor = await currentCursor();
    await applyAs(owner, [
      await mutation('grant.transferOwnership', { resourceId: docId, toPrincipalId: editor }),
    ]);
    for (const user of [owner, editor, viewer]) {
      const p = await page(user, cursor);
      const changed = p.grants.filter((g) => g.id === ownerGrantId || g.id === editorGrant);
      expect(changed.map((g) => [g.id, g.role]).sort()).toEqual(
        [
          [ownerGrantId, 'editor'],
          [editorGrant, 'owner'],
        ].sort(),
      );
    }
  });

  it("own document_user_state changes are sent; other users' are not", async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const cursor = await currentCursor();
    await applyAs(owner, [
      await mutation('userState.touch', { documentId: docId, openedAt: new Date().toISOString() }),
    ]);
    expect((await page(owner, cursor)).user_state).toHaveLength(1);
    expect((await page(editor, cursor)).user_state).toHaveLength(0);
  });

  it('never returns rows of documents the caller has no grant on', async () => {
    const [owner, stranger] = [await createUser(), await createUser()];
    const cursor = await currentCursor();
    const { docId } = await seedDocument(owner);
    await applyAs(owner, [
      await mutation('document.update', { id: docId, patch: { title: 'Private' } }, 1),
    ]);
    const p = await pullAllAs(stranger, cursor);
    expect(p.documents).toEqual([]);
    expect(p.grants).toEqual([]);
    expect(ids(p.profiles)).not.toContain(owner);
  });

  it('pages never split rows that share one change_seq', async () => {
    const owner = await createUser();
    const cursor = await currentCursor();
    const [docId, grantId] = [await newId(), await newId()];
    await sql.begin(async (tx) => {
      await tx`insert into public.documents (id) values (${docId})`;
      await tx`insert into public.access_grants (id, resource_type, resource_id, principal_type, principal_id, role)
               values (${grantId}, 'document', ${docId}, 'user', ${owner}, 'owner')`;
      await tx`insert into public.document_user_state (user_id, document_id) values (${owner}, ${docId})`;
    });
    const first = await page(owner, cursor, 1);
    expect([first.documents.length, first.grants.length, first.user_state.length]).toEqual([
      1, 1, 1,
    ]);
    const next = await page(owner, first.cursor, 1);
    expect([next.documents.length, next.grants.length, next.user_state.length]).toEqual([0, 0, 0]);
  });

  it('pages with has_more and a cursor reach the same result as one big pull', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const cursor = await currentCursor();
    for (let i = 0; i < 4; i++) {
      const { docId } = await seedDocument(owner, { title: `Doc ${i}` });
      await seedGrant(docId, editor, i % 2 ? 'viewer' : 'editor');
      await applyAs(editor, [
        await mutation('userState.touch', {
          documentId: docId,
          openedAt: new Date().toISOString(),
        }),
      ]);
    }
    const first = await page(editor, cursor, 2);
    expect(first.has_more).toBe(true);
    const small = await pullAllAs(editor, cursor, 2);
    const big = await pullAllAs(editor, cursor, 10000);
    for (const kind of ['documents', 'grants', 'profiles'] as const) {
      expect(ids(small[kind])).toEqual(ids(big[kind]));
    }
    expect(small.user_state).toHaveLength(4);
    expect(small.cursor).toBe(big.cursor);
  });

  it('returns reset_required when the cursor is below sync_horizon, but not for cursor 0', async () => {
    const user = await createUser();
    await seedDocument(user);
    const now = await currentCursor();
    const [before] = await sql<{ seq: string }[]>`select seq::text from public.sync_horizon`;
    await sql`update public.sync_horizon set seq = ${now}`;
    try {
      expect(await pullAs(user, now - 1)).toEqual({ reset_required: true });
      expect('reset_required' in (await pullAs(user, 0))).toBe(false);
      expect('reset_required' in (await pullAs(user, now))).toBe(false);
    } finally {
      await sql`update public.sync_horizon set seq = ${before!.seq}`;
    }
  });

  it('returns the input cursor unchanged when nothing is new', async () => {
    const user = await createUser();
    await seedDocument(user);
    const cursor = await currentCursor();
    expect(await pullAs(user, cursor)).toEqual({
      documents: [],
      grants: [],
      user_state: [],
      profiles: [],
      removed: [],
      cursor,
      has_more: false,
    });
  });

  it('rejects a signed-out caller', async () => {
    await expect(asAnon((tx) => tx`select public.pull_changes(0)`)).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe('pull_changes and the horizon', () => {
  it('a full pull returns a cursor at or above the sync horizon, so the next pull needs no reset', async () => {
    const user = await createUser();
    await seedDocument(user);
    await seedDocument(await createUser()); // newer activity the user cannot see
    const [before] = await sql<{ seq: string }[]>`select seq::text from public.sync_horizon`;
    const horizon = await currentCursor();
    await sql`update public.sync_horizon set seq = ${horizon}`;
    try {
      const full = await pullAllAs(user, 0);
      expect(full.cursor).toBeGreaterThanOrEqual(horizon);
      expect('reset_required' in (await pullAs(user, full.cursor))).toBe(false);
    } finally {
      await sql`update public.sync_horizon set seq = ${before!.seq}`;
    }
  });
});
