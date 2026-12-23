import 'fake-indexeddb/auto';
import { Dexie } from 'dexie';
import { uuidv7 } from '@coauthor/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLocalDatabase, type LocalDatabase } from './database';

/** Opens the database at a native version, as a newer app would. */
function openNative(name: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onsuccess = () => {
      const opened = request.result;
      connections.push(opened);
      resolve(opened);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('open failed'));
    };
  });
}

let name: string;
let databases: LocalDatabase[];
let connections: IDBDatabase[];

beforeEach(() => {
  name = `test-${uuidv7()}`;
  databases = [];
  connections = [];
});

afterEach(async () => {
  for (const connection of connections) connection.close();
  for (const db of databases) db.close();
  await Dexie.delete(name);
});

function openApp(): { db: LocalDatabase; listener: ReturnType<typeof vi.fn<() => void>> } {
  const db = createLocalDatabase(name);
  databases.push(db);
  const listener = vi.fn<() => void>();
  db.onUpgradedElsewhere(listener);
  return { db, listener };
}

const putUser = (db: LocalDatabase, value = uuidv7()) => db.syncMeta.put({ key: 'userId', value });

const CLOSED = { name: 'DatabaseClosedError' };

it('an open database closes for good when a newer app upgrades it', async () => {
  const { db, listener } = openApp();
  await putUser(db);

  await openNative(name, 30);

  expect(db.upgradedElsewhere).toBe(true);
  expect(db.isOpen()).toBe(false);
  expect(listener).toHaveBeenCalledTimes(1);
  await expect(putUser(db)).rejects.toMatchObject(CLOSED);
  await expect(db.syncMeta.get('userId')).rejects.toMatchObject(CLOSED);
  expect(listener).toHaveBeenCalledTimes(1);
});

it('a write under way when the upgrade starts is kept', async () => {
  const { db } = openApp();
  await putUser(db);
  const userId = uuidv7();

  const write = putUser(db, userId);
  const upgraded = await openNative(name, 30);

  await write;
  const row = await new Promise((resolve, reject) => {
    const request = upgraded.transaction('syncMeta').objectStore('syncMeta').get('userId');
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('read failed'));
    };
  });
  expect(row).toEqual({ key: 'userId', value: userId });
});

it('an app opened after the upgrade never uses the database', async () => {
  const before = openApp();
  await putUser(before.db);
  before.db.close();
  (await openNative(name, 30)).close();

  const { db, listener } = openApp();

  await expect(db.syncMeta.get('userId')).rejects.toMatchObject(CLOSED);
  await expect(putUser(db)).rejects.toMatchObject(CLOSED);
  expect(db.upgradedElsewhere).toBe(true);
  expect(listener).toHaveBeenCalledTimes(1);
});

it("a change in the native version's last digit is not an upgrade", async () => {
  const open = openApp();
  await putUser(open.db);

  (await openNative(name, 21)).close();
  const later = openApp();

  for (const { db, listener } of [open, later]) {
    await expect(db.syncMeta.get('userId')).resolves.toBeDefined();
    expect(db.upgradedElsewhere).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  }
});

it('deleting the database is not an upgrade', async () => {
  const { db, listener } = openApp();
  await putUser(db);

  await Dexie.delete(name);

  expect(db.upgradedElsewhere).toBe(false);
  expect(listener).not.toHaveBeenCalled();
});

it('an unsubscribed listener is not called', async () => {
  const { db } = openApp();
  const listener = vi.fn<() => void>();
  db.onUpgradedElsewhere(listener)();
  await putUser(db);

  await openNative(name, 30);

  expect(db.upgradedElsewhere).toBe(true);
  expect(listener).not.toHaveBeenCalled();
});
