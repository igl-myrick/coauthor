import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attachPersistence } from '@coauthor/editor/persistence';
import { uuidv7 } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { createDocument } from './documents';
import { UnsyncedChangesError } from './errors';
import { signedInUserId } from './context';
import { bindUser, clearLocalData } from './session';
import { seedDocument, seedGrant, seedRejectedChange, seedUserState, signIn } from './testing';
import { recordOpened, setStarred } from './userState';

let db: LocalDatabase;

beforeEach(() => {
  db = createLocalDatabase(`test-${uuidv7()}`);
});

afterEach(async () => {
  await db.delete();
});

type YDoc = Parameters<typeof attachPersistence>[1];

// `yjs` is not a dependency of this package, so a new Y.Doc comes from the class of the one
// `y-dexie` puts on a content row (as in `removal.test.ts`).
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

const updateRows = () => db.table('$contents.doc_updates').count();

/** One synced document of `userId`'s with grants, state, a profile, a cursor and content. */
const seedUserData = async (userId: string) => {
  const doc = await seedDocument(db);
  await seedGrant(db, { resourceId: doc.id, principalId: userId, role: 'owner' });
  await seedUserState(db, { userId, documentId: doc.id, starred: true });
  await db.profiles.put({
    id: userId,
    displayName: 'Sam',
    email: 'sam@example.com',
    avatarUrl: null,
    createdAt: doc.createdAt,
    updatedAt: doc.createdAt,
    deletedAt: null,
    changeSeq: 1,
  });
  await seedRejectedChange(db, doc.id);
  await db.syncMeta.put({ key: 'cursor', value: 42 });
  await writeContent(doc.id);
  await writeContent(`${doc.id}:comments`);
  await db.contentUploads.bulkPut([
    { key: doc.id, through: 1 },
    { key: `${doc.id}:comments`, through: 1 },
  ]);
  return doc;
};

const expectEmpty = async () => {
  expect(await db.documents.count()).toBe(0);
  expect(await db.accessGrants.count()).toBe(0);
  expect(await db.documentUserState.count()).toBe(0);
  expect(await db.profiles.count()).toBe(0);
  expect(await db.outbox.count()).toBe(0);
  expect(await db.rejectedChanges.count()).toBe(0);
  expect(await db.contents.count()).toBe(0);
  expect(await updateRows()).toBe(0);
  expect(await db.contentUploads.count()).toBe(0);
  expect(await db.syncMeta.get('cursor')).toBeUndefined();
};

describe('clearLocalData', () => {
  it('removes metadata, sync state, the signed-in user and every content doc', async () => {
    const userId = await signIn(db);
    await seedUserData(userId);
    expect(await updateRows()).toBeGreaterThan(0);

    await clearLocalData(db);

    await expectEmpty();
    expect(await signedInUserId(db)).toBeUndefined();
  });

  // Every table the database has, so a table added in a later version that sign-out
  // forgets fails here.
  it('leaves every table in the database empty', async () => {
    const userId = await signIn(db);
    await seedUserData(userId);
    await createDocument(db, { title: 'Draft' });
    const filled = await Promise.all(db.tables.map((table) => table.count()));
    expect(filled.every((count) => count > 0)).toBe(true);

    await clearLocalData(db, { discardUnsynced: true });

    const left = await Promise.all(
      db.tables.map(async (table) => [table.name, await table.count()] as const),
    );
    expect(left.filter(([, count]) => count > 0)).toEqual([]);
  });

  it('refuses while changes are unsynced, and clears nothing', async () => {
    const userId = await signIn(db);
    await seedUserData(userId);
    await createDocument(db, { title: 'Draft' });
    await createDocument(db, { title: 'Draft 2' });

    const error = await clearLocalData(db).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnsyncedChangesError);
    expect((error as UnsyncedChangesError).count).toBe(2);
    expect(await signedInUserId(db)).toBe(userId);
    expect(await db.documents.count()).toBe(3);
    expect(await db.contents.count()).toBe(2);
  });

  it('clears when only opens wait', async () => {
    const doc = await seedUserData(await signIn(db));
    await recordOpened(db, doc.id);

    await clearLocalData(db);

    await expectEmpty();
  });

  it('leaves opens out of the count', async () => {
    const doc = await seedUserData(await signIn(db));
    await recordOpened(db, doc.id);
    await setStarred(db, doc.id, true);

    const error = await clearLocalData(db).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnsyncedChangesError);
    expect((error as UnsyncedChangesError).count).toBe(1);
    expect(await db.outbox.count()).toBe(2);
  });

  it('clears unsynced changes when told to discard them', async () => {
    await signIn(db);
    await createDocument(db, { title: 'Draft' });

    await clearLocalData(db, { discardUnsynced: true });

    await expectEmpty();
    expect(await signedInUserId(db)).toBeUndefined();
  });
});

describe('bindUser', () => {
  it('binds a user on an empty device', async () => {
    const userId = uuidv7();

    expect(await bindUser(db, userId)).toBe('bound');
    expect(await signedInUserId(db)).toBe(userId);
  });

  it('keeps everything when the same user signs in again', async () => {
    const userId = await signIn(db);
    const doc = await seedUserData(userId);
    await createDocument(db, { title: 'Draft' });

    expect(await bindUser(db, userId)).toBe('unchanged');

    expect(await db.documents.get(doc.id)).toBeDefined();
    expect(await db.outbox.count()).toBe(1);
    expect(await db.contents.count()).toBe(2);
  });

  it("clears another user's data before binding the new one", async () => {
    const previous = await signIn(db);
    await seedUserData(previous);
    const next = uuidv7();

    expect(await bindUser(db, next)).toBe('switched');

    await expectEmpty();
    expect(await signedInUserId(db)).toBe(next);
  });

  it("refuses to switch while the other user's changes are unsynced, and changes nothing", async () => {
    const previous = await signIn(db);
    await createDocument(db, { title: 'Draft' });

    await expect(bindUser(db, uuidv7())).rejects.toBeInstanceOf(UnsyncedChangesError);

    expect(await signedInUserId(db)).toBe(previous);
    expect(await db.outbox.count()).toBe(1);
  });

  it('switches users when only opens wait', async () => {
    const doc = await seedUserData(await signIn(db));
    await recordOpened(db, doc.id);

    expect(await bindUser(db, uuidv7())).toBe('switched');

    await expectEmpty();
  });

  it('switches and discards when told to', async () => {
    await signIn(db);
    await createDocument(db, { title: 'Draft' });
    const next = uuidv7();

    expect(await bindUser(db, next, { discardUnsynced: true })).toBe('switched');

    await expectEmpty();
    expect(await signedInUserId(db)).toBe(next);
  });
});
