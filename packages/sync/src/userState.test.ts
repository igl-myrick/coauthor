import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuidv7 } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { DocumentNotFoundError } from './errors';
import { outboxEntries, seedDocument, seedUserState, signIn } from './testing';
import { recordOpened, setArchived, setStarred } from './userState';

const NOW = '2026-12-06T10:00:00.000Z';
const LATER = '2026-12-06T10:05:00.000Z';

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

const stateOf = (documentId: string) => db.documentUserState.get([userId, documentId]);

describe('setStarred and setArchived', () => {
  it('setStarred creates the state row', async () => {
    const doc = await seedDocument(db);

    await setStarred(db, doc.id, true);

    expect(await stateOf(doc.id)).toEqual({
      userId,
      documentId: doc.id,
      starred: true,
      starredChangedAt: NOW,
      archived: false,
      archivedChangedAt: null,
      lastOpenedAt: null,
      changeSeq: null,
      syncState: 'pending',
    });
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      op: 'userState.set',
      entity: 'userState',
      entityId: doc.id,
      baseVersion: null,
      attempts: 0,
    });
    expect(entries[0]?.payload).toEqual({
      documentId: doc.id,
      starred: true,
      starredChangedAt: NOW,
    });
  });

  it('setArchived updates an existing row and keeps starred', async () => {
    const doc = await seedDocument(db);
    const seeded = await seedUserState(db, {
      userId,
      documentId: doc.id,
      starred: true,
      starredChangedAt: '2026-12-01T00:00:00.000Z',
    });

    await setArchived(db, doc.id, true);

    expect(await stateOf(doc.id)).toEqual({
      ...seeded,
      archived: true,
      archivedChangedAt: NOW,
      syncState: 'pending',
    });
    const entries = await outboxEntries(db);
    expect(entries.map((e) => e.payload)).toEqual([
      { documentId: doc.id, archived: true, archivedChangedAt: NOW },
    ]);
  });
});

describe('recordOpened', () => {
  it('sets lastOpenedAt and queues a touch', async () => {
    const doc = await seedDocument(db);

    await recordOpened(db, doc.id);

    expect(await stateOf(doc.id)).toMatchObject({
      lastOpenedAt: NOW,
      starred: false,
      archived: false,
      syncState: 'pending',
    });
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      op: 'userState.touch',
      entity: 'userState',
      entityId: doc.id,
      payload: { documentId: doc.id, openedAt: NOW },
      baseVersion: null,
    });
  });

  it('recordOpened twice leaves one touch with the later time', async () => {
    const doc = await seedDocument(db);

    await recordOpened(db, doc.id);
    vi.setSystemTime(new Date(LATER));
    await recordOpened(db, doc.id);

    expect((await stateOf(doc.id))?.lastOpenedAt).toBe(LATER);
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.payload).toEqual({ documentId: doc.id, openedAt: LATER });
  });

  it('keeps a later pulled time in Postgres format', async () => {
    const doc = await seedDocument(db);
    const pulled = '2099-01-01T00:00:00.123456+00:00';
    await seedUserState(db, { userId, documentId: doc.id, lastOpenedAt: pulled });

    await recordOpened(db, doc.id);

    expect((await stateOf(doc.id))?.lastOpenedAt).toBe(pulled);
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.payload).toEqual({ documentId: doc.id, openedAt: NOW });
  });

  it('replaces an earlier pulled time in Postgres format', async () => {
    const doc = await seedDocument(db);
    // 10:00:00.5 UTC: earlier than now as an instant, later as a string.
    const pulled = '2026-12-06T11:00:00.5+01:00';
    vi.setSystemTime(new Date('2026-12-06T10:00:00.600Z'));
    await seedUserState(db, { userId, documentId: doc.id, lastOpenedAt: pulled });

    await recordOpened(db, doc.id);

    expect((await stateOf(doc.id))?.lastOpenedAt).toBe('2026-12-06T10:00:00.600Z');
  });

  it('recordOpened does nothing for a trashed document', async () => {
    const doc = await seedDocument(db, { deletedAt: NOW, deletedBy: userId });

    await recordOpened(db, doc.id);

    expect(await stateOf(doc.id)).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('missing rows', () => {
  it.each([
    ['setStarred', (id: string) => setStarred(db, id, true)],
    ['setArchived', (id: string) => setArchived(db, id, true)],
    ['recordOpened', (id: string) => recordOpened(db, id)],
  ])('%s throws DocumentNotFoundError', async (_, call) => {
    await expect(call(uuidv7())).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await db.documentUserState.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
});
