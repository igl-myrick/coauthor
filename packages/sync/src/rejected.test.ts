import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7, type PushEntry, type PushResult, type Uuid } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import {
  createDocument,
  purgeDocument,
  removalTables,
  removeDocumentLocally,
  renameDocument,
  trashDocument,
} from './documents';
import { leaveDocument, revokeAccess, shareDocument, transferOwnership } from './grants';
import { pushAll } from './push';
import { discardRejectedCreate, dismissRejectedChanges, retryCreate } from './rejected';
import {
  appliedResult,
  outboxEntries,
  rejectedResult,
  respond,
  seedDocument,
  seedGrant,
  seedRejectedChange,
  serverDocument,
  serverGrant,
  signIn,
} from './testing';
import { recordOpened, setArchived, setStarred } from './userState';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = createLocalDatabase(`test-${uuidv7()}`);
  userId = await signIn(db);
});

afterEach(async () => {
  await db.delete();
});

/** A synced document the user owns, shared with `other` as editor, with content. */
async function sharedDocument(): Promise<{ id: Uuid; other: Uuid }> {
  const doc = await seedDocument(db);
  const other = uuidv7();
  await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'owner' });
  await seedGrant(db, { resourceId: doc.id, principalId: other });
  await db.contents.bulkAdd([{ key: doc.id }, { key: `${doc.id}:comments` }]);
  await db.syncMeta.put({ key: 'cursor', value: 50 });
  return { id: doc.id, other };
}

/** Pushes everything queued, answering each entry with `answer`. */
const push = (answer: (entry: PushEntry) => PushResult) =>
  pushAll(
    db,
    respond((batch) => batch.map(answer)),
    userId,
  );

const changes = () => db.rejectedChanges.toArray();
const grantOf = (id: Uuid, principalId: Uuid) =>
  db.accessGrants.get(['document', id, 'user', principalId]);
const cursor = async () => (await db.syncMeta.get('cursor'))?.value;

async function expectRemoved(id: Uuid): Promise<void> {
  expect(await db.documents.get(id)).toBeUndefined();
  expect(
    await db.accessGrants.where('[resourceType+resourceId]').equals(['document', id]).count(),
  ).toBe(0);
  expect(await db.documentUserState.get([userId, id])).toBeUndefined();
  expect(await db.contents.where('key').startsWith(id).count()).toBe(0);
}

describe('recording a rejection', () => {
  it("a rename is recorded, and the row is the server's", async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');
    const [entry] = await db.outbox.toArray();

    await push((e) => rejectedResult(e, 'forbidden', serverDocument({ id, title: 'Server' })));

    expect(await changes()).toEqual([
      {
        mutationId: entry!.mutationId,
        documentId: id,
        op: 'document.update',
        payload: { id, patch: { title: 'Mine' } },
        reason: 'forbidden',
        changedAt: entry!.createdAt,
      },
    ]);
    const row = await db.documents.get(id);
    expect(row).toMatchObject({ title: 'Server', syncState: 'synced' });
    expect(row).not.toHaveProperty('conflictReason');
  });

  it('a forbidden trash is recorded, and the document is back', async () => {
    const { id } = await sharedDocument();
    await trashDocument(db, id);

    await push((e) => rejectedResult(e, 'forbidden', serverDocument({ id })));

    expect(await changes()).toMatchObject([{ op: 'document.trash', documentId: id }]);
    expect(await db.documents.get(id)).toMatchObject({ deletedAt: null, syncState: 'synced' });
  });

  it('a trash of a document already in Trash is not recorded', async () => {
    const { id } = await sharedDocument();
    await trashDocument(db, id);
    const deletedAt = '2026-12-02T09:00:00Z';

    await push((e) => rejectedResult(e, 'trashed', serverDocument({ id, deleted_at: deletedAt })));

    expect(await changes()).toEqual([]);
    expect(await db.documents.get(id)).toMatchObject({ deletedAt, syncState: 'synced' });
  });

  it('a change whose document is lost with it is not recorded', async () => {
    const { id } = await sharedDocument();
    await trashDocument(db, id);

    await push((e) => rejectedResult(e, 'forbidden', null));

    expect(await changes()).toEqual([]);
    await expectRemoved(id);
  });

  it('a share with someone new is recorded and leaves no grant', async () => {
    const { id } = await sharedDocument();
    const added = uuidv7();
    await shareDocument(db, id, added, 'commenter');

    await push((e) => rejectedResult(e, 'trashed', null));

    expect(await changes()).toMatchObject([
      {
        op: 'grant.set',
        documentId: id,
        payload: { principalId: added, role: 'commenter' },
        reason: 'trashed',
      },
    ]);
    expect(await grantOf(id, added)).toBeUndefined();
  });

  it("a role change is recorded, and the role is the server's", async () => {
    const { id, other } = await sharedDocument();
    await shareDocument(db, id, other, 'viewer');

    await push((e) =>
      rejectedResult(e, 'forbidden', serverGrant({ resource_id: id, principal_id: other })),
    );

    expect(await changes()).toMatchObject([{ op: 'grant.set', payload: { role: 'viewer' } }]);
    expect(await grantOf(id, other)).toMatchObject({ role: 'editor', syncState: 'synced' });
  });

  it('revoking someone who has no access is not recorded', async () => {
    const { id, other } = await sharedDocument();
    await revokeAccess(db, id, other);

    await push((e) => rejectedResult(e, 'not_found', null));

    expect(await changes()).toEqual([]);
    expect(await grantOf(id, other)).toBeUndefined();
  });

  it('a revoke already made on another device is not recorded', async () => {
    const { id, other } = await sharedDocument();
    await revokeAccess(db, id, other);
    const revoked = serverGrant({
      resource_id: id,
      principal_id: other,
      revoked_at: '2026-12-02T09:00:00Z',
    });

    // The server looks at the document first, and that is in Trash by now.
    await push((e) => rejectedResult(e, 'trashed', revoked));

    expect(await changes()).toEqual([]);
  });

  it('a revoke of someone the server has no grant for is not recorded', async () => {
    const { id } = await sharedDocument();
    const added = uuidv7();
    await shareDocument(db, id, added, 'viewer');
    await revokeAccess(db, id, added);

    await push((e) => rejectedResult(e, 'trashed', null));

    expect((await changes()).map((c) => c.op)).toEqual(['grant.set']);
  });

  it('a role or transfer already made on another device is not recorded', async () => {
    const { id, other } = await sharedDocument();
    await shareDocument(db, id, other, 'viewer');
    await transferOwnership(db, id, other);

    await push((e) =>
      rejectedResult(
        e,
        'forbidden',
        serverGrant({
          resource_id: id,
          principal_id: other,
          role: e.op === 'grant.set' ? 'viewer' : 'owner',
        }),
      ),
    );

    expect(await changes()).toEqual([]);
  });

  it('a role given again to someone revoked meanwhile is recorded', async () => {
    const { id, other } = await sharedDocument();
    await shareDocument(db, id, other, 'editor');
    const revoked = serverGrant({
      resource_id: id,
      principal_id: other,
      role: 'editor',
      revoked_at: '2026-12-02T09:00:00Z',
    });

    await push((e) => rejectedResult(e, 'trashed', revoked));

    expect(await changes()).toMatchObject([{ op: 'grant.set' }]);
  });

  it('a forbidden revoke is recorded, and the grant is live', async () => {
    const { id, other } = await sharedDocument();
    await revokeAccess(db, id, other);

    await push((e) =>
      rejectedResult(e, 'forbidden', serverGrant({ resource_id: id, principal_id: other })),
    );

    expect(await changes()).toMatchObject([{ op: 'grant.revoke', documentId: id }]);
    expect(await grantOf(id, other)).toMatchObject({ revokedAt: null, syncState: 'synced' });
  });

  it('a transfer is recorded, and the next pull is a full one', async () => {
    const { id, other } = await sharedDocument();
    await transferOwnership(db, id, other);

    await push((e) =>
      rejectedResult(e, 'invalid', serverGrant({ resource_id: id, principal_id: other })),
    );

    expect(await changes()).toMatchObject([
      { op: 'grant.transferOwnership', documentId: id, payload: { toPrincipalId: other } },
    ]);
    expect(await grantOf(id, other)).toMatchObject({ role: 'editor', syncState: 'synced' });
    expect(await cursor()).toBe(0);
  });

  it('a star is recorded and undone', async () => {
    const { id } = await sharedDocument();
    await setStarred(db, id, true);

    await push((e) => rejectedResult(e, 'trashed', null));

    expect(await changes()).toMatchObject([
      { op: 'userState.set', documentId: id, payload: { starred: true } },
    ]);
    expect(await db.documentUserState.get([userId, id])).toBeUndefined();
  });

  it('a star the server has no document for is recorded, if it once had it', async () => {
    const { id } = await sharedDocument();
    await setStarred(db, id, true);

    await push((e) => rejectedResult(e, 'not_found', null));

    expect(await changes()).toMatchObject([{ op: 'userState.set', reason: 'not_found' }]);
  });

  it('an open is not recorded', async () => {
    const { id } = await sharedDocument();
    await recordOpened(db, id);

    await push((e) => rejectedResult(e, 'forbidden', null));

    expect(await changes()).toEqual([]);
    expect(await db.documentUserState.get([userId, id])).toBeUndefined();
  });

  it('a purge is recorded, and the document comes back', async () => {
    const { id } = await sharedDocument();
    await purgeDocument(db, id);

    await push((e) => rejectedResult(e, 'forbidden', serverDocument({ id })));

    expect(await changes()).toMatchObject([{ op: 'document.purge', documentId: id }]);
    expect(await db.documents.get(id)).toMatchObject({ syncState: 'synced' });
    expect(await cursor()).toBe(0);
  });

  it('a leave is recorded, though the document is not back yet', async () => {
    const { id } = await sharedDocument();
    await leaveDocument(db, id);
    const own = serverGrant({ resource_id: id, principal_id: userId, role: 'owner' });

    await push((e) => rejectedResult(e, 'owner_rule', own));

    expect(await changes()).toMatchObject([
      { op: 'grant.leave', documentId: id, reason: 'owner_rule' },
    ]);
    expect(await grantOf(id, userId)).toMatchObject({ role: 'owner', syncState: 'synced' });
    expect(await cursor()).toBe(0);
  });

  it('a purge of a document the user no longer has is not recorded', async () => {
    const { id } = await sharedDocument();
    await purgeDocument(db, id);

    await push((e) => rejectedResult(e, 'not_found', null));

    expect(await changes()).toEqual([]);
    await expectRemoved(id);
  });

  it('keeps two rejections on one document', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');
    await trashDocument(db, id);

    await push((e) => rejectedResult(e, 'forbidden', serverDocument({ id })));

    const inOrder = (await changes()).sort((a, b) => a.changedAt.localeCompare(b.changedAt));
    expect(inOrder.map((c) => c.op)).toEqual(['document.update', 'document.trash']);
  });

  it('a rejection sent again is recorded once', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');
    const [entry] = await db.outbox.toArray();
    const reject = (e: PushEntry) => rejectedResult(e, 'forbidden', serverDocument({ id }));
    await push(reject);
    await db.outbox.put(entry!);

    await push(reject);

    expect(await changes()).toHaveLength(1);
  });

  it('records a rejection on a row a newer change protects, and keeps the newer value', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');
    const server = serverDocument({ id, title: 'Server' });
    const transport = respond(async (batch) => {
      await renameDocument(db, id, 'Newer');
      return batch.map((e) => rejectedResult(e, 'forbidden', server));
    });

    await expect(pushAll(db, transport, userId)).rejects.toThrow('offline');

    expect(await db.documents.get(id)).toMatchObject({ title: 'Newer', syncState: 'pending' });
    expect(await changes()).toMatchObject([{ payload: { patch: { title: 'Mine' } } }]);
  });

  it('records nothing for a document removed while its change was being sent', async () => {
    const { id } = await sharedDocument();
    await shareDocument(db, id, uuidv7(), 'viewer');
    const transport = respond(async (batch) => {
      await db.transaction('rw', removalTables(db), () => removeDocumentLocally(db, id, userId));
      return batch.map((e) => rejectedResult(e, 'forbidden', null));
    });

    await pushAll(db, transport, userId);

    expect(await changes()).toEqual([]);
  });
});

/** Rejects the create as `invalid` and everything else as `not_found`, as the server does. */
const rejectAll = (entry: PushEntry) =>
  rejectedResult(entry, entry.op === 'document.create' ? 'invalid' : 'not_found', null);

describe('a rejected create', () => {
  it('keeps what the user did to it', async () => {
    const id = await createDocument(db, { title: 'Plan' });
    await db.contents.bulkAdd([{ key: id }, { key: `${id}:comments` }]);
    const other = uuidv7();
    await renameDocument(db, id, 'Renamed');
    await setStarred(db, id, true);
    await recordOpened(db, id);
    await trashDocument(db, id);
    await shareDocument(db, id, other, 'editor');

    await push(rejectAll);

    expect(await db.documents.get(id)).toMatchObject({
      title: 'Renamed',
      version: 0,
      syncState: 'conflict',
      conflictReason: 'invalid',
      deletedAt: null,
      deletedBy: null,
    });
    expect(await db.documentUserState.get([userId, id])).toMatchObject({
      starred: true,
      lastOpenedAt: expect.any(String) as unknown,
    });
    const own = await grantOf(id, userId);
    expect(own).toMatchObject({ role: 'owner', syncState: 'pending' });
    expect(own).not.toHaveProperty('conflictReason');
    expect(await grantOf(id, other)).toBeUndefined();
    expect(await changes()).toMatchObject([
      { op: 'grant.set', documentId: id, reason: 'not_found' },
    ]);
    expect(await db.contents.count()).toBe(2);
  });

  it('a rejected transfer leaves the user its owner', async () => {
    const id = await createDocument(db, { title: 'Plan' });
    const other = uuidv7();
    await shareDocument(db, id, other, 'editor');
    await transferOwnership(db, id, other);

    await push(rejectAll);

    expect(await grantOf(id, userId)).toMatchObject({ role: 'owner', syncState: 'pending' });
    expect(await grantOf(id, other)).toBeUndefined();
  });

  it('a transfer made after the rejection leaves the user its owner too', async () => {
    const id = await createDocument(db, { title: 'Plan' });
    await push(rejectAll);
    const other = uuidv7();
    await shareDocument(db, id, other, 'editor');
    await transferOwnership(db, id, other);

    await push(rejectAll);

    expect(await grantOf(id, userId)).toMatchObject({ role: 'owner', syncState: 'pending' });
  });

  it('a later rename stays and records nothing', async () => {
    const id = await createDocument(db, { title: 'Plan' });
    await push(rejectAll);
    await renameDocument(db, id, 'Renamed');

    await push(rejectAll);

    expect(await db.documents.get(id)).toMatchObject({
      title: 'Renamed',
      syncState: 'conflict',
      conflictReason: 'invalid',
    });
    expect(await changes()).toEqual([]);
  });

  it('an applied answer with no row keeps the state row', async () => {
    const id = await createDocument(db, { title: 'Plan' });
    await push(rejectAll);
    await setStarred(db, id, true);

    await push((e) => appliedResult(e, null));

    expect(await db.documentUserState.get([userId, id])).toMatchObject({ starred: true });
  });
});

/** A document 'Plan' with content, whose create (and `change`, made before it) was rejected. */
async function rejectedCreate(change?: (id: Uuid) => Promise<void>): Promise<Uuid> {
  const id = await createDocument(db, { title: 'Plan' });
  await db.contents.bulkAdd([{ key: id }, { key: `${id}:comments` }]);
  await change?.(id);
  await push(rejectAll);
  return id;
}

describe('dismissRejectedChanges', () => {
  it('forgets only the given changes', async () => {
    const { id } = await sharedDocument();
    const gone = await seedRejectedChange(db, id);
    const kept = await seedRejectedChange(db, id);

    await dismissRejectedChanges(db, [gone]);
    await dismissRejectedChanges(db, [gone]);

    expect((await changes()).map((c) => c.mutationId)).toEqual([kept]);
  });

  it('leaves a later successful change alone', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');
    await push((e) => rejectedResult(e, 'forbidden', serverDocument({ id, title: 'Server' })));
    await renameDocument(db, id, 'Again');
    await push((e) => appliedResult(e, serverDocument({ id, title: 'Again', version: 4 })));

    await dismissRejectedChanges(
      db,
      (await changes()).map((c) => c.mutationId),
    );

    expect(await changes()).toEqual([]);
    expect(await db.documents.get(id)).toMatchObject({ title: 'Again', syncState: 'synced' });
  });
});

describe('retryCreate', () => {
  it('sends the document as it is now', async () => {
    let firstId: Uuid | undefined;
    const id = await rejectedCreate(async (created) => {
      firstId = (await outboxEntries(db))[0]!.mutationId;
      await setStarred(db, created, true);
      await setArchived(db, created, true);
      await recordOpened(db, created);
    });
    const state = (await db.documentUserState.get([userId, id]))!;
    const own = (await grantOf(id, userId))!;
    await renameDocument(db, id, 'Final');

    expect(await retryCreate(db, id)).toBe(true);

    const entries = await outboxEntries(db);
    expect(entries.map((e) => [e.op, e.entityId, e.payload, e.baseVersion, e.attempts])).toEqual([
      [
        'document.create',
        id,
        { id, title: 'Final', allowCopies: true, ownerGrantId: own.id },
        null,
        0,
      ],
      [
        'userState.set',
        id,
        {
          documentId: id,
          starred: true,
          starredChangedAt: state.starredChangedAt,
          archived: true,
          archivedChangedAt: state.archivedChangedAt,
        },
        null,
        0,
      ],
      ['userState.touch', id, { documentId: id, openedAt: state.lastOpenedAt }, null, 0],
    ]);
    expect(entries[0]!.mutationId).not.toBe(firstId);
    const row = await db.documents.get(id);
    expect(row).toMatchObject({ title: 'Final', syncState: 'pending' });
    expect(row).not.toHaveProperty('conflictReason');
    expect(await grantOf(id, userId)).toMatchObject({ role: 'owner', syncState: 'pending' });
    expect(await db.documentUserState.get([userId, id])).toMatchObject({ syncState: 'pending' });
  });

  it('sends only what the user set', async () => {
    const plain = await rejectedCreate();
    await retryCreate(db, plain);
    expect((await outboxEntries(db)).map((e) => e.op)).toEqual(['document.create']);
    await db.outbox.clear();

    const starred = await rejectedCreate((created) => setStarred(db, created, true));
    const state = (await db.documentUserState.get([userId, starred]))!;
    await retryCreate(db, starred);
    const entries = await outboxEntries(db);
    expect(entries.map((e) => e.op)).toEqual(['document.create', 'userState.set']);
    expect(entries[1]!.payload).toEqual({
      documentId: starred,
      starred: true,
      starredChangedAt: state.starredChangedAt,
    });
  });

  it('sends an archive on its own', async () => {
    const id = await rejectedCreate((created) => setArchived(db, created, true));
    const state = (await db.documentUserState.get([userId, id]))!;

    await retryCreate(db, id);

    expect((await outboxEntries(db))[1]).toMatchObject({
      op: 'userState.set',
      payload: {
        documentId: id,
        archived: true,
        archivedChangedAt: state.archivedChangedAt,
      },
    });
  });

  it('keeps the changes that wait for other documents, and shares', async () => {
    const { id: other } = await sharedDocument();
    const id = await rejectedCreate();
    await renameDocument(db, other, 'Other');
    await setStarred(db, other, true);
    await shareDocument(db, id, uuidv7(), 'viewer');

    await retryCreate(db, id);

    expect((await outboxEntries(db)).map((e) => e.op)).toEqual([
      'document.update',
      'userState.set',
      'grant.set',
      'document.create',
    ]);
  });

  it('makes the user its owner again after an unsent transfer', async () => {
    const id = await rejectedCreate();
    const other = uuidv7();
    await shareDocument(db, id, other, 'editor');
    await transferOwnership(db, id, other);

    await retryCreate(db, id);

    expect(await grantOf(id, userId)).toMatchObject({ role: 'owner', syncState: 'pending' });
  });

  it('twice queues one create', async () => {
    const id = await rejectedCreate();

    const done = await Promise.all([retryCreate(db, id), retryCreate(db, id)]);

    expect(done.sort()).toEqual([false, true]);
    expect((await outboxEntries(db)).map((e) => e.op)).toEqual(['document.create']);
  });

  it('a document in Trash comes out of it, since its trash is not sent', async () => {
    const id = await rejectedCreate();
    await trashDocument(db, id);

    await retryCreate(db, id);

    expect((await outboxEntries(db)).map((e) => e.op)).toEqual(['document.create']);
    expect(await db.documents.get(id)).toMatchObject({ deletedAt: null, deletedBy: null });
  });

  it('once the server accepts it, the document is synced', async () => {
    const id = await rejectedCreate();
    await retryCreate(db, id);

    await push((e) => appliedResult(e, serverDocument({ id, title: 'Plan', version: 1 })));

    expect(await db.documents.get(id)).toMatchObject({ syncState: 'synced', version: 1 });
    expect(await grantOf(id, userId)).toMatchObject({ syncState: 'synced' });
    expect(await changes()).toEqual([]);
  });

  it('rejected again, it can be retried again', async () => {
    const id = await rejectedCreate((created) => setStarred(db, created, true));
    await retryCreate(db, id);
    await push(rejectAll);

    expect(await db.documents.get(id)).toMatchObject({ syncState: 'conflict' });
    expect(await changes()).toEqual([]);
    expect(await retryCreate(db, id)).toBe(true);
  });

  it('while a rename is being sent, records nothing and keeps the title', async () => {
    const id = await rejectedCreate();
    await renameDocument(db, id, 'Final');
    const transport = respond(async (batch) => {
      await retryCreate(db, id);
      return batch.map((e) => rejectedResult(e, 'not_found', null));
    });

    await expect(pushAll(db, transport, userId)).rejects.toThrow('offline');

    expect(await db.documents.get(id)).toMatchObject({ title: 'Final', syncState: 'pending' });
    expect(await changes()).toEqual([]);
    const entries = await outboxEntries(db);
    expect(entries.map((e) => e.op)).toEqual(['document.create']);
    expect(entries[0]!.payload).toMatchObject({ title: 'Final' });
  });

  it('keeps rejected shares', async () => {
    const id = await rejectedCreate((created) => shareDocument(db, created, uuidv7(), 'viewer'));

    await retryCreate(db, id);

    expect(await changes()).toMatchObject([{ op: 'grant.set' }]);
  });
});

describe('discardRejectedCreate', () => {
  it('leaves nothing', async () => {
    const other = await sharedDocument();
    await renameDocument(db, other.id, 'Other');
    const [unrelated] = await outboxEntries(db);
    await db.outbox.clear();
    const id = await rejectedCreate(async (created) => {
      await setStarred(db, created, true);
      await shareDocument(db, created, uuidv7(), 'viewer');
    });
    await db.outbox.put(unrelated!);
    await renameDocument(db, id, 'Final');
    await setStarred(db, id, false);
    await shareDocument(db, id, uuidv7(), 'viewer');

    expect(await discardRejectedCreate(db, id)).toBe(true);

    await expectRemoved(id);
    expect(await changes()).toEqual([]);
    expect(await outboxEntries(db)).toEqual([unrelated]);
    expect(await db.documents.get(other.id)).toBeDefined();
  });

  it('removes changes that failed to send too', async () => {
    const id = await rejectedCreate();
    await renameDocument(db, id, 'Final');
    await expect(pushAll(db, respond(), userId)).rejects.toThrow('offline');

    await discardRejectedCreate(db, id);

    expect(await db.outbox.count()).toBe(0);
  });

  it('refuses while its create waits to be sent', async () => {
    const id = await rejectedCreate();
    await retryCreate(db, id);
    // As a tab running an old version of the app can leave it.
    await db.documents.update(id, { syncState: 'conflict', conflictReason: 'not_found' });

    expect(await discardRejectedCreate(db, id)).toBe(false);

    expect(await db.documents.get(id)).toBeDefined();
    expect(await db.outbox.count()).toBe(1);
  });

  it('while a change is being sent, leaves nothing behind', async () => {
    const id = await rejectedCreate();
    await shareDocument(db, id, uuidv7(), 'viewer');
    const transport = respond(async (batch) => {
      await discardRejectedCreate(db, id);
      return batch.map((e) => rejectedResult(e, 'not_found', null));
    });

    await pushAll(db, transport, userId);

    await expectRemoved(id);
    expect(await changes()).toEqual([]);
  });
});

describe('a document the server has', () => {
  it.each([
    ['in conflict, left by an old version', { syncState: 'conflict', changeSeq: null } as const],
    ['synced', { syncState: 'synced' } as const],
    ['created and waiting', { syncState: 'pending', version: 0, changeSeq: null } as const],
  ])('is neither retried nor discarded: %s', async (_, fields) => {
    const doc = await seedDocument(db, fields);

    expect(await retryCreate(db, doc.id)).toBe(false);
    expect(await discardRejectedCreate(db, doc.id)).toBe(false);

    expect(await db.documents.get(doc.id)).toEqual(doc);
    expect(await db.outbox.count()).toBe(0);
  });

  it('nor is one that is not here', async () => {
    expect(await retryCreate(db, uuidv7())).toBe(false);
    expect(await discardRejectedCreate(db, uuidv7())).toBe(false);
  });
});
