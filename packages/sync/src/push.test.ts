import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  uuidv7,
  type PushBatch,
  type PushEntry,
  type PushResult,
  type PushResults,
  type RejectionReason,
  type Uuid,
} from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { createDocument, purgeDocument, renameDocument, trashDocument } from './documents';
import { UserChangedError } from './errors';
import { leaveDocument, shareDocument, transferOwnership } from './grants';
import { isGrantProtected, protectedRows } from './protection';
import { PushResultMismatchError, pickBatch, pushAll } from './push';
import {
  fakeTransport,
  outboxEntries,
  seedDocument,
  seedGrant,
  seedUserState,
  serverDocument,
  serverGrant,
  serverUserState,
  signIn,
} from './testing';
import { setStarred } from './userState';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = createLocalDatabase(`test-${uuidv7()}`);
  userId = await signIn(db);
});

afterEach(async () => {
  await db.delete();
});

type Row = PushResult['row'];

const applied = (entry: PushEntry, row: Row): PushResult => ({
  mutation_id: entry.mutation_id,
  status: 'applied',
  row,
});

const rejected = (entry: PushEntry, reason: RejectionReason, row: Row): PushResult => ({
  mutation_id: entry.mutation_id,
  status: 'rejected',
  reason,
  row,
});

/** A transport whose n-th push answers with the n-th handler; pushes beyond them fail. */
const respond = (...handlers: ((batch: PushBatch) => PushResults | Promise<PushResults>)[]) => {
  let calls = 0;
  return fakeTransport({
    push: async (batch) => {
      const handler = handlers[calls++];
      if (handler === undefined) throw new Error('offline');
      return handler(batch);
    },
  });
};

/** A synced document the user owns, shared with `other` as editor, with content. */
async function sharedDocument(): Promise<{ id: Uuid; other: Uuid }> {
  const doc = await seedDocument(db);
  const other = uuidv7();
  await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'owner' });
  await seedGrant(db, { resourceId: doc.id, principalId: other });
  await seedUserState(db, { userId, documentId: doc.id, starred: true });
  await db.contents.bulkAdd([{ key: doc.id }, { key: `${doc.id}:comments` }]);
  return { id: doc.id, other };
}

const grantsOf = (id: Uuid) =>
  db.accessGrants.where('[resourceType+resourceId]').equals(['document', id]).toArray();

async function expectRemoved(id: Uuid): Promise<void> {
  expect(await db.documents.get(id)).toBeUndefined();
  expect(await grantsOf(id)).toEqual([]);
  expect(await db.documentUserState.get([userId, id])).toBeUndefined();
  expect(await db.contents.get(id)).toBeUndefined();
  expect(await db.contents.get(`${id}:comments`)).toBeUndefined();
}

describe('batching', () => {
  it('increments attempts before sending', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');
    await setStarred(db, id, false);
    const seen: number[] = [];

    await pushAll(
      db,
      respond(async (batch) => {
        for (const e of batch) seen.push((await db.outbox.get(e.mutation_id))!.attempts);
        return batch.map((e) => applied(e, null));
      }),
      userId,
    );

    expect(seen).toEqual([1, 1]);
  });

  it('picking a batch for a signed-out user sends nothing and changes nothing', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');
    await db.syncMeta.delete('userId');
    const transport = respond((batch) => batch.map((e) => applied(e, null)));

    await expect(pickBatch(db, userId)).rejects.toBeInstanceOf(UserChangedError);
    await expect(pushAll(db, transport, userId)).rejects.toBeInstanceOf(UserChangedError);

    expect(transport.pushed).toEqual([]);
    expect((await outboxEntries(db)).map((e) => e.attempts)).toEqual([0]);
  });

  it('sends 51 entries as two batches in order', async () => {
    const { id } = await sharedDocument();
    for (let i = 0; i < 51; i++) await setStarred(db, id, i % 2 === 0);
    const ids = (await outboxEntries(db)).map((e) => e.mutationId);
    const answer = (batch: PushBatch) =>
      batch.map((e) => applied(e, serverUserState({ user_id: userId, document_id: id })));
    const transport = respond(answer, answer);

    await pushAll(db, transport, userId);

    expect(transport.pushed.map((b) => b.length)).toEqual([50, 1]);
    expect(transport.pushed.flat().map((e) => e.mutation_id)).toEqual(ids);
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('transport failures', () => {
  it('a transport error leaves every entry with lastError', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');
    await setStarred(db, id, false);
    const ids = (await outboxEntries(db)).map((e) => e.mutationId);

    await expect(pushAll(db, respond(), userId)).rejects.toThrow('offline');

    const entries = await outboxEntries(db);
    expect(entries.map((e) => e.mutationId)).toEqual(ids);
    expect(entries.every((e) => e.lastError === 'offline' && e.attempts === 1)).toBe(true);

    const again = respond((batch) => batch.map((e) => applied(e, null)));
    await pushAll(db, again, userId);
    expect(again.pushed[0]!.map((e) => e.mutation_id)).toEqual(ids);
  });

  it('mismatched results apply nothing', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');
    await setStarred(db, id, false);
    const before = await outboxEntries(db);
    const doc = await db.documents.get(id);
    const state = await db.documentUserState.get([userId, id]);

    await expect(
      pushAll(
        db,
        respond((batch) => batch.map((e) => applied(e, null)).reverse()),
        userId,
      ),
    ).rejects.toBeInstanceOf(PushResultMismatchError);

    expect(await db.documents.get(id)).toEqual(doc);
    expect(await db.documentUserState.get([userId, id])).toEqual(state);
    expect(await outboxEntries(db)).toEqual(
      before.map((e) => ({ ...e, attempts: 1, lastError: expect.any(String) as unknown })),
    );
  });

  it('a user change during the push writes nothing', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');

    const transport = respond(async (batch) => {
      await db.syncMeta.put({ key: 'userId', value: uuidv7() });
      return batch.map((e) => applied(e, serverDocument({ id, title: 'Server', version: 4 })));
    });
    await expect(pushAll(db, transport, userId)).rejects.toBeInstanceOf(UserChangedError);

    expect(await db.documents.get(id)).toMatchObject({ title: 'Mine', syncState: 'pending' });
    expect(await db.outbox.count()).toBe(1);
  });
});

describe('applied results', () => {
  it('applied: replaces the row and marks it synced', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) => applied(e, serverDocument({ id, title: 'Server', version: 4 }))),
      ),
      userId,
    );

    expect(await db.documents.get(id)).toMatchObject({
      title: 'Server',
      version: 4,
      syncState: 'synced',
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('applied: a grant adopts the server id', async () => {
    const { id } = await sharedDocument();
    const third = uuidv7();
    await shareDocument(db, id, third, 'viewer');
    const serverId = uuidv7();

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) =>
          applied(
            e,
            serverGrant({ id: serverId, resource_id: id, principal_id: third, role: 'viewer' }),
          ),
        ),
      ),
      userId,
    );

    expect(await db.accessGrants.get(['document', id, 'user', third])).toMatchObject({
      id: serverId,
      role: 'viewer',
      syncState: 'synced',
    });
  });

  it('applied null: removes the document and its content', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');

    await pushAll(
      db,
      respond((batch) => batch.map((e) => applied(e, null))),
      userId,
    );

    await expectRemoved(id);
  });

  it('a null state row removes only the state row', async () => {
    const { id } = await sharedDocument();
    await setStarred(db, id, false);

    await pushAll(
      db,
      respond((batch) => batch.map((e) => applied(e, null))),
      userId,
    );

    expect(await db.documentUserState.get([userId, id])).toBeUndefined();
    expect(await db.documents.get(id)).toBeDefined();
    expect(await grantsOf(id)).toHaveLength(2);
    expect(await db.contents.get(id)).toBeDefined();
  });
});

describe('rejected results', () => {
  it('rejected with a row: server values, conflict and reason', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) => rejected(e, 'forbidden', serverDocument({ id, title: 'Server' }))),
      ),
      userId,
    );

    expect(await db.documents.get(id)).toMatchObject({
      title: 'Server',
      syncState: 'conflict',
      conflictReason: 'forbidden',
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('rejected null on a document clears it', async () => {
    const { id } = await sharedDocument();
    await trashDocument(db, id);

    await pushAll(
      db,
      respond((batch) => batch.map((e) => rejected(e, 'forbidden', null))),
      userId,
    );

    await expectRemoved(id);
  });

  it('rejected null create stays as a conflict', async () => {
    const id = await createDocument(db, { title: 'Plan' });
    await db.contents.add({ key: id });

    await pushAll(
      db,
      respond((batch) => batch.map((e) => rejected(e, 'invalid', null))),
      userId,
    );

    expect(await db.documents.get(id)).toMatchObject({
      title: 'Plan',
      syncState: 'conflict',
      conflictReason: 'invalid',
    });
    expect(await db.accessGrants.get(['document', id, 'user', userId])).toMatchObject({
      role: 'owner',
      syncState: 'conflict',
      conflictReason: 'invalid',
    });
    expect(await db.contents.get(id)).toBeDefined();
  });

  /** A rejected create, kept: its row, its owner grant and its content are all still here. */
  async function expectKeptCreate(id: Uuid, reason: RejectionReason): Promise<void> {
    expect(await db.documents.get(id)).toMatchObject({
      syncState: 'conflict',
      conflictReason: reason,
      changeSeq: null,
    });
    expect(await db.accessGrants.get(['document', id, 'user', userId])).toMatchObject({
      role: 'owner',
      syncState: 'conflict',
    });
    expect(await db.contents.get(id)).toBeDefined();
    expect(await db.contents.get(`${id}:comments`)).toBeDefined();
  }

  it('a later null rejection in the same batch keeps a rejected create', async () => {
    const id = await createDocument(db, { title: 'Plan' });
    await renameDocument(db, id, 'Renamed offline');
    await db.contents.bulkAdd([{ key: id }, { key: `${id}:comments` }]);

    const transport = respond((batch) =>
      batch.map((e) =>
        e.op === 'document.create' ? rejected(e, 'invalid', null) : rejected(e, 'not_found', null),
      ),
    );
    await pushAll(db, transport, userId);

    expect(transport.pushed[0]!.map((e) => e.op)).toEqual(['document.create', 'document.update']);
    await expectKeptCreate(id, 'not_found');
    expect(await db.documents.get(id)).toMatchObject({ title: 'Renamed offline' });
  });

  it('a null rejection in a later batch keeps a rejected create', async () => {
    const id = await createDocument(db, { title: 'Plan' });
    await db.contents.bulkAdd([{ key: id }, { key: `${id}:comments` }]);
    await pushAll(
      db,
      respond((batch) => batch.map((e) => rejected(e, 'invalid', null))),
      userId,
    );
    await expectKeptCreate(id, 'invalid');

    await renameDocument(db, id, 'Renamed');
    await pushAll(
      db,
      respond((batch) => batch.map((e) => rejected(e, 'not_found', null))),
      userId,
    );

    await expectKeptCreate(id, 'not_found');
  });

  it('an applied null result keeps a rejected create and its reason', async () => {
    const id = await createDocument(db, { title: 'Plan' });
    await db.contents.bulkAdd([{ key: id }, { key: `${id}:comments` }]);
    await pushAll(
      db,
      respond((batch) => batch.map((e) => rejected(e, 'invalid', null))),
      userId,
    );

    await trashDocument(db, id);
    await pushAll(
      db,
      respond((batch) => batch.map((e) => applied(e, null))),
      userId,
    );

    await expectKeptCreate(id, 'invalid');
  });
});

describe('protected rows and conflicts', () => {
  it('does not overwrite a row a newer entry protects', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');

    const transport = respond(async (batch) => {
      await renameDocument(db, id, 'Newer');
      return batch.map((e) => applied(e, serverDocument({ id, title: 'Mine', version: 4 })));
    });
    await expect(pushAll(db, transport, userId)).rejects.toThrow('offline');

    expect(await db.documents.get(id)).toMatchObject({ title: 'Newer', syncState: 'pending' });
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      op: 'document.update',
      payload: { patch: { title: 'Newer' } },
    });
  });

  it('a rejection on a protected row still marks conflict', async () => {
    const { id } = await sharedDocument();
    await renameDocument(db, id, 'Mine');

    const transport = respond(async (batch) => {
      await renameDocument(db, id, 'Newer');
      return batch.map((e) => rejected(e, 'forbidden', serverDocument({ id, title: 'Server' })));
    });
    await expect(pushAll(db, transport, userId)).rejects.toThrow('offline');

    expect(await db.documents.get(id)).toMatchObject({
      title: 'Newer',
      syncState: 'conflict',
      conflictReason: 'forbidden',
    });
  });

  it('a lower version is not written, but the row is marked synced', async () => {
    const doc = await seedDocument(db, { version: 6 });
    await renameDocument(db, doc.id, 'Mine');
    const before = await db.documents.get(doc.id);

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) => applied(e, serverDocument({ id: doc.id, title: 'Old', version: 5 }))),
      ),
      userId,
    );

    expect(await db.documents.get(doc.id)).toEqual({ ...before, syncState: 'synced' });
  });

  it('a stale grant keeps its values and its conflict', async () => {
    const { id } = await sharedDocument();
    const third = uuidv7();
    await seedGrant(db, {
      resourceId: id,
      principalId: third,
      role: 'viewer',
      version: 6,
      syncState: 'conflict',
      conflictReason: 'forbidden',
    });
    await shareDocument(db, id, third, 'editor');
    const before = await db.accessGrants.get(['document', id, 'user', third]);

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) =>
          applied(
            e,
            serverGrant({ resource_id: id, principal_id: third, role: 'commenter', version: 5 }),
          ),
        ),
      ),
      userId,
    );

    expect(await db.accessGrants.get(['document', id, 'user', third])).toEqual(before);
    expect(before).toMatchObject({ role: 'editor', syncState: 'conflict' });
  });

  it('conflict survives an applied result', async () => {
    const doc = await seedDocument(db, { syncState: 'conflict', conflictReason: 'forbidden' });
    await renameDocument(db, doc.id, 'Mine');

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) => applied(e, serverDocument({ id: doc.id, title: 'Server', version: 4 }))),
      ),
      userId,
    );

    expect(await db.documents.get(doc.id)).toMatchObject({
      title: 'Server',
      version: 4,
      syncState: 'conflict',
      conflictReason: 'forbidden',
    });
  });
});

describe('follow-on rows', () => {
  it('create applied: owner grant becomes synced', async () => {
    const id = await createDocument(db, { title: 'Plan' });

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) => applied(e, serverDocument({ id, title: 'Plan', version: 1 }))),
      ),
      userId,
    );

    expect(await db.documents.get(id)).toMatchObject({ version: 1, syncState: 'synced' });
    expect(await db.accessGrants.get(['document', id, 'user', userId])).toMatchObject({
      role: 'owner',
      syncState: 'synced',
    });
  });

  it('transfer rejected: cursor set to 0', async () => {
    const { id, other } = await sharedDocument();
    await db.syncMeta.put({ key: 'cursor', value: 50 });
    await transferOwnership(db, id, other);

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) =>
          rejected(e, 'forbidden', serverGrant({ resource_id: id, principal_id: other })),
        ),
      ),
      userId,
    );

    expect(await db.syncMeta.get('cursor')).toEqual({ key: 'cursor', value: 0 });
    expect(await db.syncMeta.get('restoreConflicts')).toBeUndefined();
    expect(await db.accessGrants.get(['document', id, 'user', other])).toMatchObject({
      role: 'editor',
      syncState: 'conflict',
      conflictReason: 'forbidden',
    });
  });

  it("transfer: previous owner's grant unprotected after it resolves", async () => {
    const { id, other } = await sharedDocument();
    await transferOwnership(db, id, other);
    expect(isGrantProtected(await protectedRows(db, userId), id, userId)).toBe(true);

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) =>
          applied(e, serverGrant({ resource_id: id, principal_id: other, role: 'owner' })),
        ),
      ),
      userId,
    );

    const p = await protectedRows(db, userId);
    expect(isGrantProtected(p, id, userId)).toBe(false);
    expect(isGrantProtected(p, id, other)).toBe(false);
    expect(await db.accessGrants.get(['document', id, 'user', other])).toMatchObject({
      role: 'owner',
      syncState: 'synced',
    });
  });

  it('purge applied: the document stays removed even if a row comes back', async () => {
    const { id } = await sharedDocument();
    await purgeDocument(db, id);

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) => applied(e, serverDocument({ id, purged_at: '2026-12-07T10:00:00Z' }))),
      ),
      userId,
    );

    await expectRemoved(id);
  });

  it('purge rejected: cursor set to 0 and restoreConflicts recorded', async () => {
    const { id } = await sharedDocument();
    await db.syncMeta.put({ key: 'cursor', value: 50 });
    await purgeDocument(db, id);

    await pushAll(
      db,
      respond((batch) => batch.map((e) => rejected(e, 'owner_rule', serverDocument({ id })))),
      userId,
    );

    expect(await db.syncMeta.get('cursor')).toEqual({ key: 'cursor', value: 0 });
    expect(await db.syncMeta.get('restoreConflicts')).toEqual({
      key: 'restoreConflicts',
      value: [{ documentId: id, reason: 'owner_rule' }],
    });
    expect(await db.documents.get(id)).toMatchObject({
      syncState: 'conflict',
      conflictReason: 'owner_rule',
    });
  });

  it("leave rejected: the user's grant is written as conflict, cursor 0", async () => {
    const { id } = await sharedDocument();
    await db.syncMeta.put({ key: 'cursor', value: 50 });
    await leaveDocument(db, id);

    await pushAll(
      db,
      respond((batch) =>
        batch.map((e) =>
          rejected(
            e,
            'owner_rule',
            serverGrant({ resource_id: id, principal_id: userId, role: 'owner' }),
          ),
        ),
      ),
      userId,
    );

    expect(await db.accessGrants.get(['document', id, 'user', userId])).toMatchObject({
      role: 'owner',
      syncState: 'conflict',
      conflictReason: 'owner_rule',
    });
    expect(await db.syncMeta.get('cursor')).toEqual({ key: 'cursor', value: 0 });
    expect(await db.syncMeta.get('restoreConflicts')).toEqual({
      key: 'restoreConflicts',
      value: [{ documentId: id, reason: 'owner_rule' }],
    });
  });
});
