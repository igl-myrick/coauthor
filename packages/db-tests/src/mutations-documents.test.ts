import { describe, expect, it } from 'vitest';
import { asAnon, createUser, newId, seedDocument, seedGrant, sql } from './harness';
import { applyAs, mutation } from './mutations';

async function doc(docId: string) {
  const [d] = await sql<
    {
      title: string;
      allow_copies: boolean;
      version: number;
      deleted_at: Date | null;
      deleted_by: string | null;
      updated_at: Date;
      change_seq: string | null;
    }[]
  >`select title, allow_copies, version, deleted_at, deleted_by, updated_at, change_seq
    from public.documents where id = ${docId}`;
  return d!;
}

async function userState(userId: string, docId: string) {
  const [s] = await sql<
    {
      starred: boolean;
      starred_changed_at: Date | null;
      archived: boolean;
      archived_changed_at: Date | null;
      last_opened_at: Date | null;
    }[]
  >`select starred, starred_changed_at, archived, archived_changed_at, last_opened_at
    from public.document_user_state where user_id = ${userId} and document_id = ${docId}`;
  return s;
}

async function createDoc(me: string, title = 'Plan') {
  const [docId, grantId] = [await newId(), await newId()];
  const m = await mutation('document.create', {
    id: docId,
    title,
    allowCopies: true,
    ownerGrantId: grantId,
  });
  const [res] = await applyAs(me, [m]);
  return { docId, grantId, m, res: res! };
}

describe('document.create', () => {
  it('document.create inserts the document and the caller as owner, returning the document row', async () => {
    const me = await createUser();
    const { docId, grantId, res } = await createDoc(me);
    expect(res).toMatchObject({
      status: 'applied',
      row: { id: docId, title: 'Plan', allow_copies: true, version: 1 },
    });
    const [g] = await sql`
      select id, role, principal_id, granted_by from public.access_grants where resource_id = ${docId}`;
    expect(g).toEqual({ id: grantId, role: 'owner', principal_id: me, granted_by: me });
  });

  it('commits as authenticated: applied rows are stamped with change_seq after commit', async () => {
    const me = await createUser();
    const { docId, res } = await createDoc(me);
    expect(res.row!.change_seq).toBeNull(); // assigned at commit (R12)
    expect((await doc(docId)).change_seq).not.toBeNull(); // the commit-time stamp ran (R1)
  });

  it('rejects non-uuidv7 ids and over-long titles as invalid', async () => {
    const me = await createUser();
    const results = await applyAs(me, [
      await mutation('document.create', {
        id: crypto.randomUUID(),
        title: 'x',
        allowCopies: true,
        ownerGrantId: await newId(),
      }),
      await mutation('document.create', {
        id: await newId(),
        title: 'x'.repeat(501),
        allowCopies: true,
        ownerGrantId: await newId(),
      }),
    ]);
    expect(results.map((r) => [r.status, r.reason])).toEqual([
      ['rejected', 'invalid'],
      ['rejected', 'invalid'],
    ]);
  });

  it('document.create replayed after applied_mutations pruning returns applied with the current row', async () => {
    const me = await createUser();
    const { docId, m } = await createDoc(me);
    await sql`delete from public.applied_mutations where mutation_id = ${m.mutationId}`;
    const [again] = await applyAs(me, [m]);
    expect(again).toMatchObject({ status: 'applied', row: { id: docId, title: 'Plan' } });
  });

  it('document.create by someone whose ownerGrantId differs on an existing id is rejected invalid', async () => {
    const me = await createUser();
    const other = await createUser();
    const { docId } = await createDoc(me);
    const [res] = await applyAs(other, [
      await mutation('document.create', {
        id: docId,
        title: 'Mine now',
        allowCopies: true,
        ownerGrantId: await newId(),
      }),
    ]);
    expect(res).toMatchObject({ status: 'rejected', reason: 'invalid', row: null });
    expect((await doc(docId)).title).toBe('Plan');
  });
});

describe('idempotency', () => {
  it('replaying a mutationId returns the stored result without re-applying', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const m = await mutation('document.update', { id: docId, patch: { title: 'Once' } }, 1);
    const [first] = await applyAs(owner, [m]);
    const [second] = await applyAs(owner, [m]);
    expect(second).toEqual(first);
    expect((await doc(docId)).version).toBe(2);
  });

  it("replaying another user's mutationId is rejected invalid and reveals nothing", async () => {
    const owner = await createUser();
    const stranger = await createUser();
    const { docId } = await seedDocument(owner, { title: 'Secret' });
    const m = await mutation('document.update', { id: docId, patch: { title: 'Secret 2' } }, 1);
    const [mine] = await applyAs(owner, [m]);
    const [theirs] = await applyAs(stranger, [m]);
    expect(theirs).toEqual({
      mutationId: m.mutationId,
      status: 'rejected',
      reason: 'invalid',
      row: null,
    });
    const [replay] = await applyAs(owner, [m]);
    expect(replay).toEqual(mine);
  });
});

describe('document.update', () => {
  it('document.update: editor may rename, viewer may not; only the owner may change allowCopies', async () => {
    const [owner, editor, viewer] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    await seedGrant(docId, viewer, 'viewer');
    const [byEditor] = await applyAs(editor, [
      await mutation('document.update', { id: docId, patch: { title: 'By editor' } }, 1),
    ]);
    expect(byEditor).toMatchObject({ status: 'applied', row: { title: 'By editor' } });
    const [byViewer] = await applyAs(viewer, [
      await mutation('document.update', { id: docId, patch: { title: 'By viewer' } }, 2),
    ]);
    expect(byViewer).toMatchObject({
      status: 'rejected',
      reason: 'forbidden',
      row: { title: 'By editor' },
    });
    const [copies] = await applyAs(editor, [
      await mutation('document.update', { id: docId, patch: { allowCopies: false } }, 2),
    ]);
    expect(copies).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    const [byOwner] = await applyAs(owner, [
      await mutation('document.update', { id: docId, patch: { allowCopies: false } }, 2),
    ]);
    expect(byOwner).toMatchObject({ status: 'applied', row: { allow_copies: false } });
  });

  it('document.update applies per-field last-write-wins even when baseVersion is stale, and bumps version', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner, { title: 'Start' });
    await applyAs(owner, [
      await mutation('document.update', { id: docId, patch: { title: 'A' } }, 1),
    ]);
    const [stale] = await applyAs(owner, [
      await mutation('document.update', { id: docId, patch: { allowCopies: false } }, 1),
    ]);
    expect(stale).toMatchObject({
      status: 'applied',
      row: { title: 'A', allow_copies: false, version: 3 },
    });
    const [staleTitle] = await applyAs(owner, [
      await mutation('document.update', { id: docId, patch: { title: 'B' } }, 1),
    ]);
    expect(staleTitle).toMatchObject({ status: 'applied', row: { title: 'B', version: 4 } });
  });

  it('applied changes set updated_at', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const before = (await doc(docId)).updated_at;
    await applyAs(owner, [
      await mutation('document.update', { id: docId, patch: { title: 'New' } }, 1),
    ]);
    expect((await doc(docId)).updated_at.getTime()).toBeGreaterThan(before.getTime());
  });

  it('document.update rejects a title over 500 characters as invalid', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const [res] = await applyAs(owner, [
      await mutation('document.update', { id: docId, patch: { title: 'x'.repeat(501) } }, 1),
    ]);
    expect(res).toMatchObject({ status: 'rejected', reason: 'invalid', row: { id: docId } });
  });
});

describe('trash and restore', () => {
  it('document.trash and document.restore are owner-only and set/clear deleted_at and deleted_by', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const [denied] = await applyAs(editor, [await mutation('document.trash', { id: docId })]);
    expect(denied).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    const [trashed] = await applyAs(owner, [await mutation('document.trash', { id: docId })]);
    expect(trashed).toMatchObject({ status: 'applied', row: { deleted_by: owner, version: 2 } });
    expect((await doc(docId)).deleted_at).not.toBeNull();
    const [denyRestore] = await applyAs(editor, [
      await mutation('document.restore', { id: docId }),
    ]);
    expect(denyRestore).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    const [restored] = await applyAs(owner, [await mutation('document.restore', { id: docId })]);
    expect(restored).toMatchObject({
      status: 'applied',
      row: { deleted_at: null, deleted_by: null, version: 3 },
    });
  });

  it('updates to a trashed document are rejected with trashed', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    await applyAs(owner, [await mutation('document.trash', { id: docId })]);
    const [rename] = await applyAs(editor, [
      await mutation('document.update', { id: docId, patch: { title: 'Late' } }, 2),
    ]);
    expect(rename).toMatchObject({ status: 'rejected', reason: 'trashed' });
    const [again] = await applyAs(owner, [await mutation('document.trash', { id: docId })]);
    expect(again).toMatchObject({ status: 'rejected', reason: 'trashed' });
    const [star] = await applyAs(editor, [
      await mutation('userState.set', {
        documentId: docId,
        starred: true,
        starredChangedAt: new Date().toISOString(),
      }),
    ]);
    expect(star).toMatchObject({ status: 'rejected', reason: 'trashed' });
  });

  it('returns rejected with the current row, or null when the caller cannot see it', async () => {
    const [owner, stranger] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const [res] = await applyAs(stranger, [
      await mutation('document.update', { id: docId, patch: { title: 'Hijack' } }, 1),
    ]);
    expect(res).toMatchObject({ status: 'rejected', reason: 'forbidden', row: null });
    const [missing] = await applyAs(stranger, [
      await mutation('document.update', { id: await newId(), patch: { title: 'x' } }, 1),
    ]);
    expect(missing).toMatchObject({ status: 'rejected', reason: 'not_found', row: null });
  });
});

describe('personal state', () => {
  it('userState.set merges starred/archived by *_changed_at', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const newer = '2026-12-02T12:00:00.000Z';
    const older = '2026-12-01T12:00:00.000Z';
    const [first] = await applyAs(owner, [
      await mutation('userState.set', {
        documentId: docId,
        starred: true,
        starredChangedAt: newer,
      }),
    ]);
    expect(first).toMatchObject({ status: 'applied', row: { starred: true, archived: false } });
    await applyAs(owner, [
      await mutation('userState.set', {
        documentId: docId,
        starred: false,
        starredChangedAt: older,
        archived: true,
        archivedChangedAt: older,
      }),
    ]);
    const s = await userState(owner, docId);
    expect(s).toMatchObject({ starred: true, archived: true });
    expect(s!.starred_changed_at!.toISOString()).toBe(newer);
  });

  it('userState.touch keeps the greatest last_opened_at', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const later = '2026-12-02T12:00:00.000Z';
    await applyAs(owner, [
      await mutation('userState.touch', { documentId: docId, openedAt: later }),
    ]);
    const [res] = await applyAs(owner, [
      await mutation('userState.touch', { documentId: docId, openedAt: '2026-12-01T00:00:00Z' }),
    ]);
    expect(res!.status).toBe('applied');
    expect((await userState(owner, docId))!.last_opened_at!.toISOString()).toBe(later);
  });

  it('userState ops require a live grant', async () => {
    const [owner, stranger] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const [res] = await applyAs(stranger, [
      await mutation('userState.touch', { documentId: docId, openedAt: new Date().toISOString() }),
    ]);
    expect(res).toMatchObject({ status: 'rejected', reason: 'forbidden', row: null });
    expect(await userState(stranger, docId)).toBeUndefined();
  });
});

describe('batches', () => {
  it('an unknown op or malformed payload is rejected invalid without aborting the batch', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const results = await applyAs(owner, [
      await mutation('document.update', { id: docId, patch: { title: 'One' } }, 1),
      await mutation('nope', {}),
      await mutation('document.update', { id: docId, patch: { title: 42 } }, 2),
      await mutation('userState.touch', { documentId: docId, openedAt: 'not a date' }),
      await mutation('document.update', { id: 'not-a-uuid', patch: { title: 'x' } }, 2),
      await mutation('userState.touch', { documentId: docId, openedAt: new Date().toISOString() }),
    ]);
    expect(results.map((r) => [r.status, r.reason])).toEqual([
      ['applied', undefined],
      ['rejected', 'invalid'],
      ['rejected', 'invalid'],
      ['rejected', 'invalid'],
      ['rejected', 'invalid'],
      ['applied', undefined],
    ]);
    expect((await doc(docId)).title).toBe('One');
    expect((await userState(owner, docId))!.last_opened_at).not.toBeNull();
  });

  it('rejects the whole call for a signed-out caller', async () => {
    await expect(asAnon((tx) => tx`select public.apply_mutations('[]'::jsonb)`)).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe('review fixes', () => {
  it('a retry that arrives while the original is still running returns its result without re-applying', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const m = await mutation('document.update', { id: docId, patch: { title: 'Once' } }, 1);
    const wire = [{ mutation_id: m.mutationId, op: m.op, payload: m.payload, base_version: 1 }];
    const first = await sql.reserve();
    try {
      await first`begin`;
      await first`set local role authenticated`;
      await first`select set_config('request.jwt.claims', ${JSON.stringify({ sub: owner, role: 'authenticated' })}, true)`;
      await first`select public.apply_mutations(${JSON.stringify(wire)}::text::jsonb)`;
      const retry = applyAs(owner, [m]); // waits for the first request's claim
      await new Promise((r) => setTimeout(r, 200));
      await first`commit`;
      const [r] = await retry;
      expect(r).toMatchObject({ status: 'applied', row: { title: 'Once', version: 2 } });
    } finally {
      await first`rollback`.catch(() => undefined);
      first.release();
    }
    expect((await doc(docId)).version).toBe(2);
  });

  it('rejects non-finite timestamps as invalid', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const [res] = await applyAs(owner, [
      await mutation('userState.touch', { documentId: docId, openedAt: 'infinity' }),
    ]);
    expect(res).toMatchObject({ status: 'rejected', reason: 'invalid' });
  });

  it('rejects a batch of more than 100 mutations', async () => {
    const owner = await createUser();
    const batch = await Promise.all(Array.from({ length: 101 }, () => mutation('nope', {})));
    await expect(applyAs(owner, batch)).rejects.toThrow(/invalid/);
  });
});
