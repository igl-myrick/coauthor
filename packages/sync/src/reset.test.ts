import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7, type PullResponse, type PushBatch, type Uuid } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { renameDocument } from './documents';
import { resetAll } from './reset';
import {
  fakeTransport,
  page,
  seedDocument,
  seedGrant,
  seedRejectedChange,
  serverDocument,
  signIn,
} from './testing';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = createLocalDatabase(`test-${uuidv7()}`);
  userId = await signIn(db);
});

afterEach(async () => {
  await db.delete();
});

async function storedCursor(): Promise<number | undefined> {
  const meta = await db.syncMeta.get('cursor');
  return meta?.key === 'cursor' ? meta.value : undefined;
}

/** A transport answering each pull with the next response in order. */
const pages = (...responses: PullResponse[]) => {
  let calls = 0;
  return fakeTransport({
    pull: () => {
      const response = responses[calls++];
      if (response === undefined) return Promise.reject(new Error('no more pages'));
      return Promise.resolve(response);
    },
  });
};

/** A synced document with the user's grant and both content docs. */
async function localDocument(overrides: Parameters<typeof seedDocument>[1] = {}) {
  const doc = await seedDocument(db, overrides);
  await seedGrant(db, { resourceId: doc.id, principalId: userId });
  await db.contents.bulkAdd([{ key: doc.id }, { key: `${doc.id}:comments` }]);
  return doc;
}

async function expectRemoved(id: Uuid) {
  expect(await db.documents.get(id)).toBeUndefined();
  expect(
    await db.accessGrants.where('[resourceType+resourceId]').equals(['document', id]).count(),
  ).toBe(0);
  expect(await db.contents.get(id)).toBeUndefined();
  expect(await db.contents.get(`${id}:comments`)).toBeUndefined();
}

describe('resetAll', () => {
  it('pushes before pulling', async () => {
    const doc = await localDocument();
    await renameDocument(db, doc.id, 'Mine');
    const order: string[] = [];
    const transport = fakeTransport({
      push: (batch: PushBatch) => {
        order.push('push');
        return Promise.resolve(
          batch.map((e) => ({ mutation_id: e.mutation_id, status: 'applied' as const, row: null })),
        );
      },
      pull: (cursor) => {
        order.push('pull');
        return Promise.resolve(page({ cursor }));
      },
    });

    await resetAll(db, transport, userId, 500);

    expect(order).toEqual(['push', 'pull']);
  });

  it('a failed push leaves the cursor and pulls nothing', async () => {
    const doc = await localDocument();
    await renameDocument(db, doc.id, 'Mine');
    await db.syncMeta.put({ key: 'cursor', value: 7 });
    const transport = fakeTransport({ push: () => Promise.reject(new Error('offline')) });

    await expect(resetAll(db, transport, userId, 500)).rejects.toThrow('offline');

    expect(transport.pulled).toEqual([]);
    expect(await storedCursor()).toBe(7);
  });

  it('drops documents not returned, with content, and writes the cursor', async () => {
    const gone = await localDocument();
    const kept = await localDocument();
    await db.syncMeta.put({ key: 'cursor', value: 7 });
    const transport = pages(
      page({ documents: [serverDocument({ id: kept.id })], cursor: 50, has_more: true }),
      page({ cursor: 90 }),
    );

    expect(await resetAll(db, transport, userId, 500)).toBe('done');

    expect(transport.pulled).toEqual([0, 50]);
    await expectRemoved(gone.id);
    expect(await db.documents.get(kept.id)).toBeDefined();
    expect(await db.contents.get(kept.id)).toBeDefined();
    expect(await storedCursor()).toBe(90);
  });

  it('keeps protected documents and rejected creates', async () => {
    const edited = await localDocument();
    const rejected = await seedDocument(db, {
      syncState: 'conflict',
      version: 0,
      changeSeq: null,
      conflictReason: 'invalid',
    });
    const gone = await localDocument();
    // A conflict an old version of the app left: the server has had this document.
    const old = await localDocument({ syncState: 'conflict', version: 3, changeSeq: null });
    // A write made during the run protects its document.
    const transport = fakeTransport({
      pull: async () => {
        await renameDocument(db, edited.id, 'Mine');
        return page({ cursor: 90 });
      },
    });

    expect(await resetAll(db, transport, userId, 500)).toBe('done');

    expect(await db.documents.get(edited.id)).toBeDefined();
    expect(await db.contents.get(edited.id)).toBeDefined();
    expect(await db.documents.get(rejected.id)).toBeDefined();
    await expectRemoved(gone.id);
    await expectRemoved(old.id);
  });

  it('a document returned then removed in a later page is dropped', async () => {
    const doc = await localDocument();
    const transport = pages(
      page({ documents: [serverDocument({ id: doc.id })], cursor: 50, has_more: true }),
      page({ removed: [doc.id], cursor: 90 }),
    );

    await resetAll(db, transport, userId, 500);

    await expectRemoved(doc.id);
  });

  it('an interrupted reset keeps the old cursor', async () => {
    const doc = await localDocument();
    await db.syncMeta.put({ key: 'cursor', value: 7 });
    const transport = pages(page({ cursor: 50, has_more: true }));

    await expect(resetAll(db, transport, userId, 500)).rejects.toThrow('no more pages');

    expect(await storedCursor()).toBe(7);
    expect(await db.documents.get(doc.id)).toBeDefined();
  });

  it('a skipped page means no finish', async () => {
    const stale = await localDocument();
    const edited = await localDocument();
    await db.syncMeta.put({ key: 'cursor', value: 7 });
    const transport = fakeTransport({
      pull: async () => {
        await renameDocument(db, edited.id, 'Mine');
        return page({ documents: [serverDocument({ id: edited.id })], cursor: 90 });
      },
    });

    expect(await resetAll(db, transport, userId, 500)).toBe('held');

    expect(await db.documents.get(stale.id)).toBeDefined();
    expect(await storedCursor()).toBe(7);
  });

  it('a completed reset drops rejected changes whose document is not here', async () => {
    const gone = await localDocument();
    await seedRejectedChange(db, gone.id);
    await seedRejectedChange(db, uuidv7());

    await resetAll(db, pages(page({ cursor: 90 })), userId, 500);

    expect(await db.rejectedChanges.count()).toBe(0);
  });
});
