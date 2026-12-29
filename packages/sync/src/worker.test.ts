import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuidv7, type PushBatch, type PushResults, type Uuid } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { renameDocument } from './documents';
import {
  fakeLocks,
  fakeTransport,
  outboxEntries,
  page,
  seedDocument,
  serverDocument,
  signIn,
} from './testing';
import { SyncTimeoutError } from './time-limit';
import { SyncAuthError, type SyncTransport } from './transport';
import { createSyncWorker, type SyncWorker, type SyncWorkerOptions } from './worker';

let db: LocalDatabase;
let docId: Uuid;
let workers: SyncWorker[];

beforeEach(async () => {
  db = createLocalDatabase(`test-${uuidv7()}`);
  await signIn(db);
  docId = (await seedDocument(db)).id;
  workers = [];
});

afterEach(async () => {
  for (const worker of workers) await worker.stop();
  await db.delete();
});

/** Real timers only: faking them stalls `fake-indexeddb`. */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Long enough that a trigger never fires during the test. */
const NEVER = 60_000;

/** Every entry applied, with the server's document row. Batches here hold document updates. */
const acceptAll = (batch: PushBatch): PushResults =>
  batch.map((entry) => ({
    mutation_id: entry.mutation_id,
    status: 'applied',
    row: serverDocument({ id: (entry.payload as { id: Uuid }).id, title: 'Renamed', version: 4 }),
  }));

function worker(transport: SyncTransport, options: SyncWorkerOptions = {}): SyncWorker {
  const created = createSyncWorker(db, transport, {
    intervalMs: 50,
    debounceMs: 10,
    locks: fakeLocks(),
    events: null,
    ...options,
  });
  workers.push(created);
  return created;
}

/** A gate a fake push waits on. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/** Waits until `holder` has the lock and has finished the run that start begins. */
async function settled(holder: SyncWorker, pulled: unknown[]): Promise<void> {
  await vi.waitFor(() => expect(pulled.length).toBeGreaterThan(0));
  await holder.syncNow();
}

describe('lock', () => {
  it('only the lock holder runs', async () => {
    const locks = fakeLocks();
    const firstTransport = fakeTransport();
    const secondTransport = fakeTransport();
    const first = worker(firstTransport, { locks });
    const second = worker(secondTransport, { locks });
    first.start();
    second.start();

    await vi.waitFor(() => expect(firstTransport.pulled.length).toBeGreaterThan(0));
    await second.syncNow();
    await sleep(150);
    expect(secondTransport.pulled).toEqual([]);
    expect(secondTransport.pushed).toEqual([]);
  });

  it('takes over when the holder stops', async () => {
    const locks = fakeLocks();
    const firstTransport = fakeTransport();
    const secondTransport = fakeTransport();
    const first = worker(firstTransport, { locks });
    const second = worker(secondTransport, { locks });
    first.start();
    second.start();
    await vi.waitFor(() => expect(firstTransport.pulled.length).toBeGreaterThan(0));

    await first.stop();
    const pulledByFirst = firstTransport.pulled.length;
    await vi.waitFor(() => expect(secondTransport.pulled.length).toBeGreaterThan(0));
    expect(firstTransport.pulled).toHaveLength(pulledByFirst);
  });

  it('syncNow without the lock makes the holder run', async () => {
    const locks = fakeLocks();
    const firstTransport = fakeTransport();
    const secondTransport = fakeTransport();
    const first = worker(firstTransport, { locks, intervalMs: NEVER });
    const second = worker(secondTransport, { locks, intervalMs: NEVER });
    first.start();
    second.start();
    await settled(first, firstTransport.pulled);
    const before = firstTransport.pulled.length;

    await second.syncNow();

    await vi.waitFor(() => expect(firstTransport.pulled).toHaveLength(before + 1));
    await sleep(50);
    expect(firstTransport.pulled).toHaveLength(before + 1);
    expect(secondTransport.pulled).toEqual([]);
  });

  it("a request from another worker ends the holder's pause", async () => {
    await renameDocument(db, docId, 'Renamed');
    const locks = fakeLocks();
    let authorized = false;
    const transport = fakeTransport({
      push: (batch) =>
        authorized ? Promise.resolve(acceptAll(batch)) : Promise.reject(new SyncAuthError()),
    });
    const first = worker(transport, { locks, intervalMs: 30 });
    const second = worker(fakeTransport(), { locks, intervalMs: NEVER });
    first.start();
    second.start();
    await vi.waitFor(() => expect(first.lastError).toBeInstanceOf(SyncAuthError));

    authorized = true;
    await second.syncNow();

    // More than the one run asked for: the interval works again too.
    await vi.waitFor(() => expect(transport.pulled.length).toBeGreaterThan(2));
    expect(first.lastError).toBeNull();
  });

  it('a request to a stopped or signed-out holder does nothing', async () => {
    const locks = fakeLocks();
    const transport = fakeTransport();
    const first = worker(transport, { locks, intervalMs: NEVER });
    const second = worker(fakeTransport(), { locks, intervalMs: NEVER });
    first.start();
    second.start();
    await settled(first, transport.pulled);
    const before = transport.pulled.length;

    await db.syncMeta.delete('userId');
    await second.syncNow();
    await sleep(50);
    expect(transport.pulled).toHaveLength(before);

    await signIn(db);
    await first.stop();
    await second.syncNow();
    await sleep(50);
    expect(transport.pulled).toHaveLength(before);
  });

  it('works without BroadcastChannel', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    try {
      const locks = fakeLocks();
      const transport = fakeTransport();
      const first = worker(transport, { locks, intervalMs: NEVER });
      const second = worker(fakeTransport(), { locks, intervalMs: NEVER });
      first.start();
      second.start();
      await settled(first, transport.pulled);
      await expect(second.syncNow()).resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('start throws without a lock manager', () => {
    vi.stubGlobal('navigator', {});
    try {
      const unlocked = createSyncWorker(db, fakeTransport(), { locks: undefined, events: null });
      expect(() => unlocked.start()).toThrow(/lock/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stop withdraws a waiting lock request', async () => {
    const locks = fakeLocks();
    const firstTransport = fakeTransport();
    const secondTransport = fakeTransport();
    const thirdTransport = fakeTransport();
    const first = worker(firstTransport, { locks });
    const second = worker(secondTransport, { locks });
    first.start();
    second.start();
    await vi.waitFor(() => expect(firstTransport.pulled.length).toBeGreaterThan(0));

    await second.stop();
    await first.stop();
    // The lock is free again: a third worker gets it, and the second never ran.
    worker(thirdTransport, { locks }).start();
    await vi.waitFor(() => expect(thirdTransport.pulled.length).toBeGreaterThan(0));
    expect(secondTransport.pulled).toEqual([]);
  });
});

describe('runs', () => {
  it('syncNow pushes then pulls', async () => {
    const calls: string[] = [];
    const transport = fakeTransport({
      push: (batch) => {
        calls.push('push');
        return Promise.resolve(acceptAll(batch));
      },
      pull: (cursor) => {
        calls.push('pull');
        return Promise.resolve(page({ cursor }));
      },
    });
    const w = worker(transport, { intervalMs: NEVER, debounceMs: NEVER });
    w.start();
    await vi.waitFor(() => expect(calls).toEqual(['pull'])); // the start run: nothing to push

    await renameDocument(db, docId, 'Renamed');
    await w.syncNow();
    expect(calls).toEqual(['pull', 'push', 'pull']);
    expect(await outboxEntries(db)).toEqual([]);
    expect(w.lastError).toBeNull();
  });

  it('one run at a time; a trigger during a run causes exactly one more', async () => {
    await renameDocument(db, docId, 'Renamed');
    const pushGate = gate();
    const transport = fakeTransport({
      push: async (batch) => {
        await pushGate.wait;
        return acceptAll(batch);
      },
    });
    const w = worker(transport, { intervalMs: NEVER, debounceMs: NEVER });
    w.start();
    await vi.waitFor(() => expect(transport.pushed).toHaveLength(1));

    const joined = [w.syncNow(), w.syncNow(), w.syncNow()];
    await sleep(20);
    expect(transport.pulled).toEqual([]); // still in the first run's push
    pushGate.open();
    await Promise.all(joined);

    // The start run (push, pull), then one more run (nothing to push, pull).
    expect(transport.pushed).toHaveLength(1);
    expect(transport.pulled).toHaveLength(2);
    await sleep(20);
    expect(transport.pulled).toHaveLength(2);
  });

  it('a user switch mid-run writes nothing', async () => {
    let switchUser = false;
    const transport = fakeTransport({
      push: async (batch) => {
        if (switchUser) await db.syncMeta.put({ key: 'userId', value: uuidv7() });
        return acceptAll(batch);
      },
    });
    const w = worker(transport, { intervalMs: NEVER, debounceMs: NEVER });
    w.start();
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(1));

    await renameDocument(db, docId, 'Local title');
    switchUser = true;
    await expect(w.syncNow()).resolves.toBeUndefined();

    expect(transport.pushed).toHaveLength(1);
    expect(transport.pulled).toHaveLength(1); // the run stopped before pulling
    const entries = await outboxEntries(db);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.entityId).toBe(docId);
    const row = await db.documents.get(docId);
    expect(row?.title).toBe('Local title');
    expect(row?.syncState).toBe('pending');
    expect(w.lastError).toBeNull();
  });
});

describe('pausing and errors', () => {
  it('SyncAuthError pauses until syncNow', async () => {
    await renameDocument(db, docId, 'Renamed');
    let authorized = false;
    const transport = fakeTransport({
      push: (batch) =>
        authorized ? Promise.resolve(acceptAll(batch)) : Promise.reject(new SyncAuthError()),
    });
    // No interval here, so nothing else runs while the pause is established.
    const w = worker(transport, { intervalMs: NEVER });
    w.start();
    await vi.waitFor(() => expect(w.lastError).toBeInstanceOf(SyncAuthError));
    expect(transport.pushed).toHaveLength(1);

    // An outbox write doesn't push while paused.
    await renameDocument(db, docId, 'Renamed again');
    await sleep(150);
    expect(transport.pushed).toHaveLength(1);
    expect(transport.pulled).toEqual([]);

    authorized = true;
    await w.syncNow();
    expect(transport.pushed).toHaveLength(2);
    expect(transport.pulled.length).toBeGreaterThan(0);
    expect(await outboxEntries(db)).toEqual([]);
    expect(w.lastError).toBeNull();

    // No longer paused: an outbox write pushes again.
    await renameDocument(db, docId, 'Renamed a third time');
    await vi.waitFor(() => expect(transport.pushed).toHaveLength(3));
  });

  it('the interval does not run while paused', async () => {
    await renameDocument(db, docId, 'Renamed');
    const transport = fakeTransport({ push: () => Promise.reject(new SyncAuthError()) });
    const w = worker(transport, { intervalMs: 20 });
    w.start();
    await vi.waitFor(() => expect(w.lastError).toBeInstanceOf(SyncAuthError));

    // Paused: ten intervals pass without a run.
    const pushed = transport.pushed.length;
    await sleep(200);
    expect(transport.pushed).toHaveLength(pushed);
    expect(transport.pulled).toEqual([]);
  });

  it('a follow-up the outbox trigger queued does not run after the run pauses', async () => {
    await renameDocument(db, docId, 'Renamed');
    const pushGate = gate();
    const transport = fakeTransport({
      push: async () => {
        await pushGate.wait;
        throw new SyncAuthError();
      },
    });
    const w = worker(transport, { intervalMs: NEVER, debounceMs: 10 });
    w.start();
    await vi.waitFor(() => expect(transport.pushed).toHaveLength(1));

    // A write during the run: its debounced trigger queues a follow-up.
    await renameDocument(db, docId, 'Renamed again');
    await sleep(100);
    pushGate.open();
    await vi.waitFor(() => expect(w.lastError).toBeInstanceOf(SyncAuthError));

    await sleep(100);
    expect(transport.pushed).toHaveLength(1);
  });

  it('a follow-up syncNow asked for still runs after the run pauses', async () => {
    await renameDocument(db, docId, 'Renamed');
    const pushGate = gate();
    const transport = fakeTransport({
      push: async () => {
        await pushGate.wait;
        throw new SyncAuthError();
      },
    });
    const w = worker(transport, { intervalMs: NEVER, debounceMs: NEVER });
    w.start();
    await vi.waitFor(() => expect(transport.pushed).toHaveLength(1));

    const next = w.syncNow();
    pushGate.open();
    await next;
    expect(transport.pushed).toHaveLength(2);
  });

  it('errors are recorded, not thrown', async () => {
    const transport = fakeTransport({
      push: () => Promise.reject(new Error('server down')),
    });
    const w = worker(transport, { intervalMs: NEVER, debounceMs: NEVER });
    w.start();
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(1));

    await renameDocument(db, docId, 'Renamed');
    await expect(w.syncNow()).resolves.toBeUndefined();
    expect(w.lastError?.message).toBe('server down');
    expect((await outboxEntries(db))[0]?.lastError).toBe('server down');
  });
});

describe('triggers', () => {
  it('runs on interval, focus and online', async () => {
    const ticking = fakeTransport();
    worker(ticking).start();
    // The start run, then the interval.
    await vi.waitFor(() => expect(ticking.pulled.length).toBeGreaterThanOrEqual(3));
    for (const w of workers.splice(0)) await w.stop();

    const events = new EventTarget();
    const transport = fakeTransport();
    worker(transport, { intervalMs: NEVER, events }).start();
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(1));
    events.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(2));
    events.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(3));
  });

  it('an outbox write triggers one debounced run', async () => {
    const transport = fakeTransport({ push: (batch) => Promise.resolve(acceptAll(batch)) });
    // A wide debounce, so three writes 100 ms apart always land inside it, however slow the
    // machine. Without the debounce, the first write's run would take the entry, and the
    // next write would need a second entry and a second push.
    worker(transport, { intervalMs: NEVER, debounceMs: 1000 }).start();
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(1));

    await renameDocument(db, docId, 'One');
    await sleep(100);
    await renameDocument(db, docId, 'Two');
    await sleep(100);
    await renameDocument(db, docId, 'Three');
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(2), { timeout: 3000 });
    await sleep(200);
    expect(transport.pushed).toHaveLength(1);
    expect(transport.pushed[0]).toHaveLength(1);
    expect(transport.pulled).toHaveLength(2);
  });

  it('a new unsent entry triggers a run even when the unsent count does not rise', async () => {
    await renameDocument(db, docId, 'Renamed');
    // Signed out, a run does nothing, so the entry stays unsent.
    const meta = await db.syncMeta.get('userId');
    await db.syncMeta.delete('userId');
    const transport = fakeTransport({ push: (batch) => Promise.resolve(acceptAll(batch)) });
    worker(transport, { intervalMs: NEVER, debounceMs: 10 }).start();
    await sleep(100);
    expect(transport.pushed).toEqual([]);

    // One transaction: signed in again, and the unsent entry replaced by another, so the
    // number of unsent entries stays 1 from one emission to the next.
    const replacement = uuidv7();
    await db.transaction('rw', db.outbox, db.syncMeta, async () => {
      await db.syncMeta.put(meta!);
      const [entry] = await outboxEntries(db);
      await db.outbox.delete(entry!.mutationId);
      await db.outbox.add({ ...entry!, mutationId: replacement });
    });

    await vi.waitFor(() => expect(transport.pushed).toHaveLength(1));
    expect(transport.pushed[0]!.map((e) => e.mutation_id)).toEqual([replacement]);
  });

  it('stop removes triggers and waits for the run', async () => {
    await renameDocument(db, docId, 'Renamed');
    const pushGate = gate();
    const events = new EventTarget();
    const transport = fakeTransport({
      push: async (batch) => {
        await pushGate.wait;
        return acceptAll(batch);
      },
    });
    const w = worker(transport, { events });
    w.start();
    await vi.waitFor(() => expect(transport.pushed).toHaveLength(1));

    let stopped = false;
    const stopping = w.stop().then(() => (stopped = true));
    await sleep(20);
    expect(stopped).toBe(false);
    pushGate.open();
    await stopping;
    expect(transport.pulled).toHaveLength(1); // the run finished before stop resolved

    events.dispatchEvent(new Event('focus'));
    events.dispatchEvent(new Event('online'));
    await renameDocument(db, docId, 'Renamed again');
    await w.syncNow();
    await sleep(150);
    expect(transport.pushed).toHaveLength(1);
    expect(transport.pulled).toHaveLength(1);
  });
});

describe('time limit', () => {
  const ids = (batch: PushBatch | undefined) => batch?.map((entry) => entry.mutation_id);

  it('a hung push is given up, and its batch goes out again', async () => {
    await renameDocument(db, docId, 'Renamed');
    let hang = true;
    const transport = fakeTransport({
      push: (batch) => {
        if (!hang) return Promise.resolve(acceptAll(batch));
        hang = false;
        return new Promise<PushResults>(() => undefined);
      },
    });
    const w = worker(transport, { intervalMs: NEVER, debounceMs: NEVER, requestTimeoutMs: 50 });
    w.start();
    await vi.waitFor(() => expect(w.lastError).toBeInstanceOf(SyncTimeoutError));
    expect(await outboxEntries(db)).toHaveLength(1);

    await w.syncNow();

    expect(transport.pushed).toHaveLength(2);
    expect(ids(transport.pushed[1])).toEqual(ids(transport.pushed[0]));
    expect(await outboxEntries(db)).toEqual([]);
    expect(w.lastError).toBeNull();
  });

  it('a late answer writes nothing', async () => {
    await renameDocument(db, docId, 'Renamed');
    const lateGate = gate();
    let hang = true;
    const answeredLate = vi.fn();
    const transport = fakeTransport({
      push: async (batch) => {
        if (!hang) return acceptAll(batch);
        hang = false;
        await lateGate.wait;
        answeredLate();
        return acceptAll(batch).map((result) => ({
          ...result,
          row: serverDocument({ id: docId, title: 'Late', version: 5 }),
        }));
      },
    });
    const w = worker(transport, { intervalMs: NEVER, debounceMs: NEVER, requestTimeoutMs: 50 });
    w.start();
    await vi.waitFor(() => expect(w.lastError).toBeInstanceOf(SyncTimeoutError));
    await w.syncNow();

    lateGate.open();
    await vi.waitFor(() => expect(answeredLate).toHaveBeenCalled());
    // Time for the late answer to be written, if anything still listened for it.
    await sleep(50);
    expect((await db.documents.get(docId))?.title).toBe('Renamed');
  });

  it("a hung pull doesn't keep stop waiting", async () => {
    const locks = fakeLocks();
    const hung = fakeTransport({ pull: () => new Promise(() => undefined) });
    const next = fakeTransport();
    const first = worker(hung, { locks, intervalMs: NEVER, requestTimeoutMs: 50 });
    first.start();
    worker(next, { locks, intervalMs: NEVER }).start();
    await vi.waitFor(() => expect(hung.pulled).toHaveLength(1));

    await first.stop();

    await vi.waitFor(() => expect(next.pulled.length).toBeGreaterThan(0));
  });
});
