import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuidv7 } from '@coauthor/shared';
import { currentUserId, pending } from './context';
import { createLocalDatabase, type LocalDatabase } from './database';
import { NotSignedInError } from './errors';
import { enqueue, type NewEntry } from './outbox';
import { outboxEntries, seedDocument } from './testing';

const NOW = '2026-12-06T10:00:00.000Z';
const at = (ms: number) => new Date(Date.parse(NOW) + ms).toISOString();

let db: LocalDatabase;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  db = createLocalDatabase(`test-${uuidv7()}`);
});

afterEach(async () => {
  vi.useRealTimers();
  await db.delete();
});

const put = (entry: NewEntry, now = NOW) =>
  db.transaction('rw', db.outbox, () => enqueue(db, entry, now));

const update = (id: string, patch: { title?: string; allowCopies?: boolean }, baseVersion = 3) =>
  put({ op: 'document.update', entityId: id, payload: { id, patch }, baseVersion });

const touch = (id: string, openedAt: string) =>
  put({
    op: 'userState.touch',
    entityId: id,
    payload: { documentId: id, openedAt },
    baseVersion: null,
  });

describe('enqueue', () => {
  it('appends an entry with entity, attempts 0 and the given time', async () => {
    const id = uuidv7();
    await put({ op: 'document.trash', entityId: id, payload: { id }, baseVersion: 3 });

    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.mutationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(entries[0]).toEqual({
      mutationId: entries[0]?.mutationId,
      op: 'document.trash',
      entity: 'document',
      entityId: id,
      payload: { id },
      baseVersion: 3,
      createdAt: NOW,
      attempts: 0,
    });
  });

  it('orders entries made in the same millisecond', async () => {
    const ids = [uuidv7(), uuidv7(), uuidv7()];
    for (const id of ids) {
      await put({ op: 'document.trash', entityId: id, payload: { id }, baseVersion: 1 });
    }

    const entries = await outboxEntries(db);
    expect(entries.map((e) => e.entityId)).toEqual(ids);
    expect(entries.map((e) => e.createdAt)).toEqual([at(0), at(1), at(2)]);
  });

  it('stays after an entry with a later createdAt', async () => {
    const a = uuidv7();
    const b = uuidv7();
    await put({ op: 'document.trash', entityId: a, payload: { id: a }, baseVersion: 1 }, at(5000));
    await put({ op: 'document.trash', entityId: b, payload: { id: b }, baseVersion: 1 });

    const entries = await outboxEntries(db);
    expect(entries.map((e) => [e.entityId, e.createdAt])).toEqual([
      [a, at(5000)],
      [b, at(5001)],
    ]);
  });

  it('merges a rename into the newest unsent update', async () => {
    const id = uuidv7();
    await update(id, { title: 'A' }, 3);
    const [first] = await outboxEntries(db);
    await update(id, { allowCopies: false }, 4);
    await update(id, { title: 'B' }, 5);

    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      ...first,
      payload: { id, patch: { title: 'B', allowCopies: false } },
      baseVersion: 3,
    });
  });

  it('appends a rename after a later trash', async () => {
    const id = uuidv7();
    await update(id, { title: 'A' });
    await put({ op: 'document.trash', entityId: id, payload: { id }, baseVersion: 3 });
    await update(id, { title: 'B' });

    const entries = await outboxEntries(db);
    expect(entries.map((e) => e.op)).toEqual([
      'document.update',
      'document.trash',
      'document.update',
    ]);
  });

  it('ignores other entities when merging', async () => {
    const id = uuidv7();
    await update(id, { title: 'A' });
    await touch(id, NOW);
    await update(id, { title: 'B' });

    const entries = await outboxEntries(db);
    expect(entries.map((e) => e.op)).toEqual(['document.update', 'userState.touch']);
    expect(entries[0]?.payload).toEqual({ id, patch: { title: 'B' } });
  });

  it('appends a rename when the newest update was sent', async () => {
    const id = uuidv7();
    await update(id, { title: 'A' });
    const [first] = await outboxEntries(db);
    await db.outbox.update(first!.mutationId, { attempts: 1 });
    await update(id, { title: 'B' });

    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({ ...first, attempts: 1 });
    expect(entries[1]?.payload).toEqual({ id, patch: { title: 'B' } });
  });

  it('replaces an unsent touch', async () => {
    const id = uuidv7();
    await touch(id, at(0));
    const [first] = await outboxEntries(db);
    await touch(id, at(60_000));

    const entries = await outboxEntries(db);
    expect(entries).toEqual([{ ...first, payload: { documentId: id, openedAt: at(60_000) } }]);
  });

  it('appends a touch when the earlier one was sent', async () => {
    const id = uuidv7();
    await touch(id, at(0));
    const [first] = await outboxEntries(db);
    await db.outbox.update(first!.mutationId, { attempts: 2 });
    await touch(id, at(60_000));

    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({ ...first, attempts: 2 });
    expect(entries[1]?.payload).toEqual({ documentId: id, openedAt: at(60_000) });
  });
});

describe('context', () => {
  it('pending keeps a rejected create', async () => {
    expect(pending()).toEqual({ syncState: 'pending' });
    expect(pending(await seedDocument(db))).toEqual({ syncState: 'pending' });
    const conflict = { syncState: 'conflict', conflictReason: 'invalid' } as const;
    expect(pending(await seedDocument(db, { ...conflict, version: 0 }))).toEqual(conflict);
    // The server has this one: an old version of the app left the conflict.
    expect(pending(await seedDocument(db, { ...conflict, version: 3 }))).toEqual({
      syncState: 'pending',
    });
  });

  it('currentUserId throws NotSignedInError when signed out', async () => {
    await expect(currentUserId(db)).rejects.toBeInstanceOf(NotSignedInError);
    const userId = uuidv7();
    await db.syncMeta.put({ key: 'userId', value: userId });
    expect(await currentUserId(db)).toBe(userId);
  });
});
