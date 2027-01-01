import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveBase } from '@coauthor/editor/persistence';
import { uuidv7, type Uuid } from '@coauthor/shared';
import type { Agreed } from './at-risk';
import { createLocalDatabase, type LocalDatabase } from './database';
import { createDocument, renameDocument } from './documents';
import { UnsyncedChangesError, UserChangedError } from './errors';
import { signedInUserId } from './context';
import { bindUser, clearLocalData } from './session';
import {
  seedDocument,
  seedGrant,
  seedRefusedEdits,
  seedRejectedChange,
  seedUserState,
  signIn,
  writeContent,
  markAllUploaded,
} from './testing';
import { recordOpened } from './userState';

let db: LocalDatabase;

beforeEach(() => {
  db = createLocalDatabase(`test-${uuidv7()}`);
});

afterEach(async () => {
  await db.delete();
});

/** The user was shown the document, with nothing set aside or refused. */
const agreed = (documentId: Uuid): Agreed => ({ documentId, setAside: false, refused: false });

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
  // Without a copy, which would put the document at risk.
  await seedRefusedEdits(db, doc.id, { copy: null });
  await db.syncMeta.put({ key: 'cursor', value: 42 });
  await writeContent(db, doc.id);
  await writeContent(db, `${doc.id}:comments`);
  await markAllUploaded(db, doc.id);
  await markAllUploaded(db, `${doc.id}:comments`);
  await saveBase(db, doc.id, new Uint8Array([0, 0]), 0);
  return doc;
};

const expectEmpty = async () => {
  expect(await db.documents.count()).toBe(0);
  expect(await db.accessGrants.count()).toBe(0);
  expect(await db.documentUserState.count()).toBe(0);
  expect(await db.profiles.count()).toBe(0);
  expect(await db.outbox.count()).toBe(0);
  expect(await db.rejectedChanges.count()).toBe(0);
  expect(await db.refusedEdits.count()).toBe(0);
  expect(await db.contents.count()).toBe(0);
  expect(await updateRows()).toBe(0);
  expect(await db.contentUploads.count()).toBe(0);
  expect(await db.contentBases.count()).toBe(0);
  expect(await db.syncMeta.get('cursor')).toBeUndefined();
};

describe('clearLocalData', () => {
  it('removes metadata, sync state, the signed-in user and every content doc', async () => {
    const userId = await signIn(db);
    await seedUserData(userId);
    expect(await updateRows()).toBeGreaterThan(0);

    await clearLocalData(db, userId);

    await expectEmpty();
    expect(await signedInUserId(db)).toBeUndefined();
  });

  // Every table the database has, so a table added in a later version that sign-out
  // forgets fails here.
  it('leaves every table in the database empty', async () => {
    const userId = await signIn(db);
    await seedUserData(userId);
    const id = await createDocument(db, { title: 'Draft' });
    const filled = await Promise.all(db.tables.map((table) => table.count()));
    expect(filled.every((count) => count > 0)).toBe(true);

    await clearLocalData(db, userId, { agreed: [agreed(id)] });

    const left = await Promise.all(
      db.tables.map(async (table) => [table.name, await table.count()] as const),
    );
    expect(left.filter(([, count]) => count > 0)).toEqual([]);
  });

  it('refuses a document missing from `agreed`, naming all of them, and clears nothing', async () => {
    const userId = await signIn(db);
    await seedUserData(userId);
    const first = await createDocument(db, { title: 'Draft' });
    const second = await createDocument(db, { title: 'Draft 2' });

    const error = await clearLocalData(db, userId, { agreed: [agreed(first)] }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(UnsyncedChangesError);
    expect((error as UnsyncedChangesError).documents.map(({ documentId }) => documentId)).toEqual([
      first,
      second,
    ]);
    expect(await signedInUserId(db)).toBe(userId);
    expect(await db.documents.count()).toBe(3);
    expect(await db.contents.count()).toBe(2);
  });

  it('refuses for unsaved edits in an open document, until it is in `agreed`', async () => {
    const userId = await signIn(db);
    const { id } = await seedUserData(userId);
    const unsaved = () => [id];

    const error = await clearLocalData(db, userId, { unsaved }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnsyncedChangesError);
    expect((error as UnsyncedChangesError).documents.map(({ documentId }) => documentId)).toEqual([
      id,
    ]);
    expect(await db.documents.count()).toBeGreaterThan(0);

    await clearLocalData(db, userId, { agreed: [agreed(id)], unsaved });
    await expectEmpty();
  });

  it('refuses for content alone that may not have uploaded', async () => {
    const userId = await signIn(db);
    const doc = await seedUserData(userId);
    await writeContent(db, doc.id);

    await expect(clearLocalData(db, userId)).rejects.toBeInstanceOf(UnsyncedChangesError);

    expect(await updateRows()).toBeGreaterThan(0);
  });

  it('clears a rejected create only once confirmed', async () => {
    const userId = await signIn(db);
    const { id } = await seedDocument(db, {
      version: 0,
      changeSeq: null,
      syncState: 'conflict',
    });

    await expect(clearLocalData(db, userId)).rejects.toBeInstanceOf(UnsyncedChangesError);
    await clearLocalData(db, userId, { agreed: [agreed(id)] });

    await expectEmpty();
  });

  it("doesn't refuse for a new edit to a confirmed document", async () => {
    const userId = await signIn(db);
    const doc = await seedUserData(userId);
    await renameDocument(db, doc.id, 'Confirmed');
    await writeContent(db, doc.id);

    await clearLocalData(db, userId, { agreed: [agreed(doc.id)] });

    await expectEmpty();
  });

  it('clears when only opens wait', async () => {
    const userId = await signIn(db);
    const doc = await seedUserData(userId);
    await recordOpened(db, doc.id);

    await clearLocalData(db, userId);

    await expectEmpty();
  });

  it("leaves another account's data alone, whatever is confirmed", async () => {
    const previous = uuidv7();
    const current = await signIn(db);
    const doc = await seedUserData(current);
    const draft = await createDocument(db, { title: 'Draft' });

    await expect(clearLocalData(db, previous)).rejects.toBeInstanceOf(UserChangedError);
    await expect(clearLocalData(db, previous, { agreed: [agreed(draft)] })).rejects.toBeInstanceOf(
      UserChangedError,
    );

    expect(await signedInUserId(db)).toBe(current);
    expect(await db.documents.get(doc.id)).toBeDefined();
    expect(await db.documents.get(draft)).toBeDefined();
  });

  it('goes ahead when another tab already signed out', async () => {
    await expect(clearLocalData(db, uuidv7())).resolves.toBeUndefined();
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

  it('refuses to switch for content alone that may not have uploaded', async () => {
    const previous = await signIn(db);
    const doc = await seedUserData(previous);
    await writeContent(db, doc.id);

    await expect(bindUser(db, uuidv7())).rejects.toBeInstanceOf(UnsyncedChangesError);

    expect(await signedInUserId(db)).toBe(previous);
    expect(await db.documents.get(doc.id)).toBeDefined();
  });
});
