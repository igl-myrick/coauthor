import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachPersistence, saveBase } from '@coauthor/editor/persistence';
import { uuidv7 } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { purgeDocument, removalTables, removeDocumentLocally } from './documents';
import { DocumentNotFoundError } from './errors';
import { leaveDocument } from './grants';
import { applyPage } from './pull';
import {
  outboxEntries,
  page,
  seedDocument,
  seedGrant,
  seedRefusedEdits,
  seedRejectedChange,
  seedUserState,
  signIn,
} from './testing';

const NOW = '2026-12-06T10:00:00.000Z';

let db: LocalDatabase;
let userId: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  db = createLocalDatabase(`test-${uuidv7()}`);
  userId = await signIn(db);
});

afterEach(async () => {
  vi.useRealTimers();
  await db.delete();
});

type YDoc = Parameters<typeof attachPersistence>[1];

// `yjs` is not a dependency of this package, so a new Y.Doc comes from the class of the one
// `y-dexie` puts on a content row (as in `database.test.ts`).
const newYDoc = async (): Promise<YDoc> => {
  const key = uuidv7();
  await db.contents.add({ key });
  const row = (await db.contents.get(key)) as unknown as { doc: YDoc };
  const YDocClass = row.doc.constructor as new () => YDoc;
  await db.contents.delete(key);
  return new YDocClass();
};

const writeContent = async (key: string) => {
  const doc = await newYDoc();
  const handle = attachPersistence(db, doc, key);
  await handle.whenSynced;
  doc.getText('t').insert(0, 'secret');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await handle.detach();
};

const updateRows = (key: string) =>
  db.table('$contents.doc_updates').where('k').equals(key).count();

/** A document with an owner (someone else), the user's grant, state and both content docs. */
const seedFull = async () => {
  const doc = await seedDocument(db);
  await seedGrant(db, { resourceId: doc.id, principalId: uuidv7(), role: 'owner' });
  await seedGrant(db, { resourceId: doc.id, principalId: userId });
  await seedUserState(db, { userId, documentId: doc.id, starred: true });
  await writeContent(doc.id);
  await writeContent(`${doc.id}:comments`);
  await db.contentUploads.bulkPut([
    { key: doc.id, through: 1 },
    { key: `${doc.id}:comments`, through: 1 },
  ]);
  return doc;
};

const expectPresent = async (id: string) => {
  expect(await db.documents.get(id)).toBeDefined();
  expect(
    await db.accessGrants.where('[resourceType+resourceId]').equals(['document', id]).count(),
  ).toBe(2);
  expect(await db.documentUserState.get([userId, id])).toBeDefined();
  for (const key of [id, `${id}:comments`]) {
    expect(await db.contents.get(key)).toBeDefined();
    expect(await updateRows(key)).toBeGreaterThan(0);
    expect(await db.contentUploads.get(key)).toBeDefined();
  }
};

const expectRemoved = async (id: string) => {
  expect(await db.documents.get(id)).toBeUndefined();
  expect(
    await db.accessGrants.where('[resourceType+resourceId]').equals(['document', id]).count(),
  ).toBe(0);
  expect(await db.documentUserState.get([userId, id])).toBeUndefined();
  for (const key of [id, `${id}:comments`]) {
    expect(await db.contents.get(key)).toBeUndefined();
    expect(await updateRows(key)).toBe(0);
    expect(await db.contentUploads.get(key)).toBeUndefined();
  }
};

describe('purge and leave', () => {
  it('purgeDocument removes metadata, grants, state and content', async () => {
    const doc = await seedFull();
    await expectPresent(doc.id);

    await purgeDocument(db, doc.id);

    await expectRemoved(doc.id);
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      op: 'document.purge',
      entity: 'document',
      entityId: doc.id,
      payload: { id: doc.id },
      baseVersion: 3,
      attempts: 0,
    });
  });

  it('leaveDocument removes the same and queues grant.leave', async () => {
    const doc = await seedFull();

    await leaveDocument(db, doc.id);

    await expectRemoved(doc.id);
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      op: 'grant.leave',
      entity: 'grant',
      entityId: `${doc.id}:${userId}`,
      payload: { resourceId: doc.id },
      baseVersion: 2,
      attempts: 0,
    });
  });

  it.each([
    ['purgeDocument', (id: string) => purgeDocument(db, id)],
    ['leaveDocument', (id: string) => leaveDocument(db, id)],
    [
      'a pulled removal',
      (id: string) => applyPage(db, userId, page({ removed: [id] }), { advanceCursor: true }),
    ],
  ])('%s leaves other documents alone', async (_, call) => {
    const doc = await seedFull();
    const other = await seedFull();

    await call(doc.id);

    await expectRemoved(doc.id);
    await expectPresent(other.id);
  });

  it('removing a document deletes its rejected changes', async () => {
    const doc = await seedFull();
    const other = await seedFull();
    await seedRejectedChange(db, doc.id);
    const kept = await seedRejectedChange(db, other.id);

    await purgeDocument(db, doc.id);

    expect(await db.rejectedChanges.toCollection().primaryKeys()).toEqual([kept]);
  });

  it('removing a document deletes its refused edits', async () => {
    const doc = await seedFull();
    const other = await seedFull();
    await seedRefusedEdits(db, doc.id);
    await seedRefusedEdits(db, doc.id, { kind: 'comments', copy: null, comments: 1 });
    const kept = await seedRefusedEdits(db, other.id);

    await db.transaction('rw', removalTables(db), () => removeDocumentLocally(db, doc.id, userId));

    expect(await db.refusedEdits.toCollection().primaryKeys()).toEqual([kept]);
  });

  it('removing a document deletes its base', async () => {
    const doc = await seedFull();
    const other = await seedFull();
    await saveBase(db, doc.id, new Uint8Array([0, 0]), 0);
    await saveBase(db, other.id, new Uint8Array([0, 0]), 0);
    expect(await db.contentBases.count()).toBe(2);

    await db.transaction('rw', removalTables(db), () => removeDocumentLocally(db, doc.id, userId));

    expect(await db.contentBases.toCollection().primaryKeys()).toEqual([other.id]);
  });

  it('rolls back purge entirely', async () => {
    const doc = await seedFull();
    db.outbox.hook('creating', () => {
      throw new Error('full');
    });

    await expect(purgeDocument(db, doc.id)).rejects.toThrow('full');
    await expect(leaveDocument(db, doc.id)).rejects.toThrow('full');

    await expectPresent(doc.id);
    expect(await db.outbox.count()).toBe(0);
  });

  it.each([
    ['purgeDocument', (id: string) => purgeDocument(db, id)],
    ['leaveDocument', (id: string) => leaveDocument(db, id)],
  ])('%s throws DocumentNotFoundError', async (_, call) => {
    await expect(call(uuidv7())).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await db.outbox.count()).toBe(0);
  });
});
