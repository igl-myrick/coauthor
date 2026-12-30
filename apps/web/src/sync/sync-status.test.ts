import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  purgeDocument,
  renameDocument,
  waitingDocuments,
  type LocalDatabase,
  type SyncHealth,
} from '@coauthor/sync';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createSessionStatusStore, type SessionStatusStore } from '../auth/session-status';
import type { ConnectionState } from '../content/connection-state';
import { openContentSession, type ContentSession } from '../editor/content-session';
import { fakeContentManager } from '../test/fake-content';
import { nextVersion, openNative } from '../test/open-native';
import { testDatabase } from '../test/render-app';
import { putDocument } from '../test/seed';
import { stopOnUpgrade } from '../upgrade/stop-on-upgrade';
import type { SyncKind } from './sync-rules';
import { createSyncStatus } from './sync-status';

const IN: ConnectionState = {
  kind: 'connected',
  readOnly: false,
  synced: true,
  unsyncedChanges: 0,
};
const HOUR = 3_600_000;

let db: LocalDatabase;
let userId: Uuid;
let documentId: Uuid;
let content: ReturnType<typeof fakeContentManager>;
let worker: ReturnType<typeof fakeWorker>;
let sessionStatus: SessionStatusStore;
let events: EventTarget;
/** Run after each test, last first. */
let cleanups: (() => void)[];

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
  documentId = (await putDocument(db)).id;
  content = fakeContentManager(db);
  worker = fakeWorker();
  sessionStatus = createSessionStatusStore();
  sessionStatus.setState({ hasSession: true });
  events = new EventTarget();
  cleanups = [];
});

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) cleanup();
  content.manager.closeAll();
  vi.restoreAllMocks();
  await db.delete();
});

/** Longer than the usual second, for a busy computer; only a failing test waits it out. */
function until(check: () => void | Promise<void>): Promise<void> {
  return vi.waitFor(check, { timeout: 3000, interval: 5 });
}

function fakeWorker() {
  const listeners = new Set<() => void>();
  let health: SyncHealth = 'working';
  return {
    get health() {
      return health;
    },
    onHealthChange(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: SyncHealth) {
      health = next;
      for (const listener of listeners) listener();
    },
  };
}

/** Starts the source and waits for its first read. `kinds` is every kind it told of since. */
async function start(options: Partial<Parameters<typeof createSyncStatus>[0]> = {}) {
  const status = createSyncStatus({
    db,
    worker,
    content: content.manager,
    sessionStatus,
    events,
    stuckMs: 100,
    everyMs: 5,
    ...options,
  });
  cleanups.push(() => {
    status.stop();
  });
  const kind = () => status.getSnapshot().kind;
  const counted = () => [...status.getSnapshot().counted];
  await until(() => {
    expect(kind()).toBe('synced');
  });
  const kinds: SyncKind[] = [];
  status.subscribe(() => kinds.push(kind()));
  const becomes = (expected: SyncKind) =>
    until(() => {
      expect(kind()).toBe(expected);
    });
  return { status, kind, counted, kinds, becomes };
}

/** Counts the source's reads, which are the only ones that take in the outbox. */
function countReads(): () => number {
  const transaction = vi.spyOn(db, 'transaction');
  return () =>
    transaction.mock.calls.filter(
      ([mode, tables]) => mode === 'r' && Array.isArray(tables) && tables.includes(db.outbox),
    ).length;
}

/** Waits until the source has taken in everything saved so far. */
async function caughtUp(reads: () => number): Promise<void> {
  // The first read to begin from here on sees it all; once a second begins, that one is done.
  for (let read = 0; read < 2; read += 1) {
    const before = reads();
    content.setUnsaved([]);
    await until(() => {
      expect(reads()).toBeGreaterThan(before);
    });
  }
}

/** A clock that moves only when told, so a slow computer can't make anything look stuck. */
function stopClock(): { advance(ms: number): void } {
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  return {
    advance: (ms) => {
      now += ms;
    },
  };
}

/** Types into the content and waits until it is saved here. */
async function type(session: ContentSession): Promise<void> {
  const last = async () => (await waitingDocuments(db))[0]?.content[0]?.last ?? 0;
  await session.loaded;
  const before = await last();
  session.doc.getText('test').insert(0, 'x');
  await until(async () => {
    expect(await last()).toBeGreaterThan(before);
  });
}

function setOnline(online: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
}

test('a rename shows as syncing, then stuck, then synced once pushed', async () => {
  const { counted, kinds, becomes } = await start();

  await renameDocument(db, documentId, 'New');
  await becomes('waiting');
  expect(counted()).toEqual([documentId]);
  // As a push that worked does.
  await db.outbox.clear();
  await becomes('synced');

  expect(counted()).toEqual([]);
  expect(kinds).toEqual(['syncing', 'waiting', 'synced']);
});

test('an edit starts the 30 seconds again', async () => {
  const clock = stopClock();
  const { kinds, becomes } = await start({ stuckMs: 400 });
  // As another tab's: the document isn't open in this one.
  const elsewhere = openContentSession(db, documentId);
  cleanups.push(() => {
    elsewhere.close();
  });
  for (let write = 0; write < 8; write += 1) {
    await type(elsewhere);
    // The read that type() made may be the last one, so ask through the source's own.
    const reads = countReads();
    await caughtUp(reads);
    clock.advance(100);
  }
  expect(kinds).toEqual(['syncing']);

  clock.advance(300);
  await becomes('waiting');
});

test('coming back online starts them again', async () => {
  const { status, counted, kinds, becomes } = await start();
  await renameDocument(db, documentId, 'New');
  await becomes('waiting');

  worker.set('failing');
  setOnline(false);
  events.dispatchEvent(new Event('offline'));
  await becomes('offline');
  expect(counted()).toEqual([documentId]);

  // The worker hears of it first, and then forgets its failures.
  setOnline(true);
  worker.set('unknown');
  events.dispatchEvent(new Event('online'));

  expect(status.getSnapshot()).toEqual({ kind: 'syncing', counted: new Set() });
  expect(kinds).toEqual(['syncing', 'waiting', 'unreachable', 'offline', 'syncing']);
  await becomes('waiting');
});

test('so does coming back online in a tab that never saw it was offline', async () => {
  const { kind, becomes } = await start();
  await renameDocument(db, documentId, 'New');
  await becomes('waiting');

  events.dispatchEvent(new Event('online'));

  expect(kind()).toBe('syncing');
});

test('waking from sleep starts them again', async () => {
  const clock = stopClock();
  const { kind, kinds, becomes } = await start();
  const reads = countReads();
  await renameDocument(db, documentId, 'New');
  await becomes('syncing');

  clock.advance(HOUR);
  await caughtUp(reads);
  clock.advance(99);
  await caughtUp(reads);
  expect(kind()).toBe('syncing');

  clock.advance(1);
  await becomes('waiting');
  expect(kinds).toEqual(['syncing', 'waiting']);
});

test("a document open here and saved doesn't count; losing its connection counts it at once", async () => {
  const { kind, counted, kinds } = await start({ stuckMs: 60_000 });
  const lease = content.manager.acquire(documentId, userId);
  content.setState(documentId, IN);
  await type(lease.session);
  await caughtUp(countReads());
  expect(kinds).toEqual([]);

  content.setState(documentId, { kind: 'offline' });

  expect(kind()).toBe('waiting');
  expect(counted()).toEqual([documentId]);
});

test('a document closed right after typing is syncing, not stuck', async () => {
  const { status, kinds } = await start({ stuckMs: 60_000 });
  const lease = content.manager.acquire(documentId, userId);
  content.setState(documentId, IN);
  await type(lease.session);
  await caughtUp(countReads());

  lease.release();

  expect(status.getSnapshot()).toEqual({ kind: 'syncing', counted: new Set() });
  await caughtUp(countReads());
  expect(kinds).toEqual(['syncing']);
});

test('a document deleted forever is counted', async () => {
  const { counted, becomes } = await start();

  await purgeDocument(db, documentId);
  await becomes('waiting');

  expect(await db.documents.get(documentId)).toBeUndefined();
  expect(counted()).toEqual([documentId]);
});

test('a failed save is noticed without a database change', async () => {
  const { becomes } = await start({ stuckMs: 60_000 });

  content.setUnsaved([documentId]);

  await becomes('syncing');
});

test('a failed save stops counting once its document closes', async () => {
  const { becomes } = await start({ stuckMs: 60_000 });
  const lease = content.manager.acquire(documentId, userId);
  content.setUnsaved([documentId]);
  await becomes('syncing');

  // The edit goes with it: nothing is left to sync.
  lease.release();

  await becomes('synced');
});

test('the counted documents stay the same object when only the kind changes', async () => {
  const { status, kind, becomes } = await start();
  await renameDocument(db, documentId, 'New');
  await becomes('waiting');
  const { counted } = status.getSnapshot();

  worker.set('failing');

  expect(kind()).toBe('unreachable');
  expect(status.getSnapshot().counted).toBe(counted);
});

test('the session, and how syncing goes, show at once', async () => {
  const { kind } = await start();

  worker.set('paused');
  expect(kind()).toBe('not-syncing');
  sessionStatus.setState({ hasSession: false });
  expect(kind()).toBe('signed-out');
});

test('while the app starts, not knowing how syncing goes is syncing', async () => {
  const clock = stopClock();
  const { kind, becomes } = await start({ startingMs: 100 });
  worker.set('unknown');
  expect(kind()).toBe('syncing');

  clock.advance(100);
  await becomes('own-synced');
});

test('time without a connection counts as waiting', async () => {
  const clock = stopClock();
  const { kind, counted } = await start({ stuckMs: 1000 });
  const lease = content.manager.acquire(documentId, userId);
  content.setState(documentId, { kind: 'offline' });
  await type(lease.session);
  await caughtUp(countReads());
  clock.advance(1000);

  content.setState(documentId, { kind: 'connecting' });

  expect(kind()).toBe('waiting');
  expect(counted()).toEqual([documentId]);
});

test('without a worker, it says so', () => {
  const status = createSyncStatus({
    db,
    worker: null,
    content: content.manager,
    sessionStatus,
    events,
  });
  cleanups.push(() => {
    status.stop();
  });
  expect(status.getSnapshot().kind).toBe('not-syncing');
});

test('the snapshot stays the same object when nothing changed', async () => {
  const { status, becomes } = await start();
  await renameDocument(db, documentId, 'New');
  await becomes('waiting');
  const snapshot = status.getSnapshot();
  const listener = vi.fn();
  status.subscribe(listener);

  await putDocument(db);
  content.manager.acquire(documentId, userId);
  worker.set('working');
  events.dispatchEvent(new Event('offline'));
  await caughtUp(countReads());

  expect(status.getSnapshot()).toBe(snapshot);
  expect(listener).not.toHaveBeenCalled();
});

/** Makes the source's reads fail until `mend`. */
function breakReads(failure: Error) {
  const broken = vi.spyOn(db, 'transaction').mockRejectedValue(failure);
  return { reads: () => broken.mock.calls.length, mend: () => broken.mockRestore() };
}

test('after a failed read the last status stays, and it reads again later', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { status, becomes } = await start({ stuckMs: 60_000, rereadMs: 20 });
  const snapshot = status.getSnapshot();
  const { reads, mend } = breakReads(new Error('broken'));
  content.setUnsaved([]);
  // The second is the new watch's.
  await until(() => {
    expect(reads()).toBeGreaterThan(1);
  });
  expect(status.getSnapshot()).toBe(snapshot);

  mend();
  await renameDocument(db, documentId, 'New');

  await becomes('syncing');
});

test('failed reads in a row warn once, and one after a good read warns again', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { becomes } = await start({ stuckMs: 60_000, rereadMs: 20 });
  const failure = new Error('broken');
  const first = breakReads(failure);
  content.setUnsaved([]);
  await until(() => {
    expect(first.reads()).toBeGreaterThan(3);
  });
  expect(warn.mock.calls).toEqual([[expect.any(String), failure]]);

  first.mend();
  await renameDocument(db, documentId, 'New');
  await becomes('syncing');
  breakReads(failure);
  content.setUnsaved([]);

  await until(() => {
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

test('after stop, a failed read is not tried again', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { status } = await start({ rereadMs: 20 });
  const { reads } = breakReads(new Error('broken'));
  content.setUnsaved([]);
  await until(() => {
    expect(warn).toHaveBeenCalled();
  });

  status.stop();
  const before = reads();
  // As below: nothing says "no read is coming", and a slow computer can't make this fail.
  await new Promise((resolve) => setTimeout(resolve, 100));

  expect(reads()).toBe(before);
});

test('readNow takes in a finished change without waiting for the next read', async () => {
  // Only readNow can bring a second read.
  const { status, kind, kinds } = await start({ everyMs: 600_000 });
  await renameDocument(db, documentId, 'New');
  expect(await status.readNow()).toBe(true);
  expect(kind()).toBe('syncing');

  await db.outbox.clear();
  expect(await status.readNow()).toBe(true);

  expect(kinds).toEqual(['syncing', 'synced']);
});

test('readNow keeps the status when its read fails', async () => {
  const { status, kind } = await start({ everyMs: 600_000 });
  await renameDocument(db, documentId, 'New');
  await status.readNow();
  await db.outbox.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const broken = vi.spyOn(db.outbox, 'toArray').mockImplementation(() => {
    throw new Error('broken');
  });

  expect(await status.readNow()).toBe(true);

  expect(broken).toHaveBeenCalled();
  expect(kind()).toBe('syncing');
});

test('readNow says so when stopped, before or during its read', async () => {
  const { status, kinds } = await start({ everyMs: 600_000 });
  vi.spyOn(db, 'transaction').mockReturnValue(new Promise(() => undefined) as never);

  const during = status.readNow();
  status.stop();

  expect(await during).toBe(false);
  expect(await status.readNow()).toBe(false);
  expect(kinds).toEqual([]);
});

test('after stop, nothing is read', async () => {
  const { status, kinds } = await start();
  const reads = countReads();
  await caughtUp(reads);

  status.stop();
  const before = reads();
  await renameDocument(db, documentId, 'New');
  content.setUnsaved([documentId]);
  worker.set('failing');
  events.dispatchEvent(new Event('online'));
  sessionStatus.setState({ hasSession: false });
  // Nothing on hand says "no read is coming", so this gives one ten times the pause between
  // reads. A slow computer can only make the test miss a read, never fail.
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(reads()).toBe(before);
  expect(kinds).toEqual([]);
});

test('after stop, a waiting document no longer becomes stuck', async () => {
  const { status, kinds, becomes } = await start({ stuckMs: 200 });
  await renameDocument(db, documentId, 'New');
  await becomes('syncing');

  status.stop();
  // As above: well past the time it would have been stuck.
  await new Promise((resolve) => setTimeout(resolve, 400));

  expect(kinds).toEqual(['syncing']);
});

test('stopOnUpgrade stops the status', async () => {
  const { status, kinds } = await start();
  stopOnUpgrade(db, {
    syncWorker: null,
    backgroundUpload: null,
    contentAuth: { stop: () => undefined, content: content.manager },
    syncStatus: status,
  });

  const newer = await openNative(db.name, nextVersion(db));
  cleanups.push(() => {
    newer.close();
  });
  worker.set('failing');

  expect(kinds).toEqual([]);
});
