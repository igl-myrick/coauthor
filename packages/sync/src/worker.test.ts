import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuidv7, type PushBatch, type PushResults, type Uuid } from '@coauthor/shared';
import { createLocalDatabase, type LocalDatabase } from './database';
import { renameDocument } from './documents';
import type { SyncHealth } from './health';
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

describe('health', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A server that works until it is told to fail. Every run pulls, so `pulled` counts runs. */
  function server() {
    let error: Error | null = null;
    const transport = fakeTransport({
      push: (batch) => Promise.resolve(acceptAll(batch)),
      pull: (cursor) =>
        error === null ? Promise.resolve(page({ cursor })) : Promise.reject(error),
    });
    return {
      transport,
      pulled: transport.pulled,
      fail: (next: Error = new Error('server down')) => (error = next),
      recover: () => (error = null),
    };
  }

  /** A worker that runs only when asked to: no interval, outbox trigger or retry. */
  function quiet(transport: SyncTransport, options: SyncWorkerOptions = {}): SyncWorker {
    return worker(transport, {
      intervalMs: NEVER,
      debounceMs: NEVER,
      retryMs: NEVER,
      announceMs: NEVER,
      ...options,
    });
  }

  const becomes = (w: SyncWorker, health: SyncHealth) =>
    vi.waitFor(() => expect(w.health).toBe(health));

  /** Every value `health` changes to from now on. */
  function changes(w: SyncWorker): SyncHealth[] {
    const seen: SyncHealth[] = [];
    w.onHealthChange(() => seen.push(w.health));
    return seen;
  }

  /** The channel the workers share, as another tab has it. Closed by the caller. */
  function listen(onMessage: (data: unknown) => void = () => undefined): BroadcastChannel {
    const channel = new BroadcastChannel(`coauthor-sync:${db.name}`);
    channel.addEventListener('message', (event: MessageEvent<unknown>) => onMessage(event.data));
    return channel;
  }

  it('is unknown, then working after a sync', async () => {
    const w = quiet(server().transport);
    const seen = changes(w);
    expect(w.health).toBe('unknown');
    w.start();
    await becomes(w, 'working');

    await w.syncNow(); // no change, so no call
    expect(seen).toEqual(['working']);
  });

  it('an unsubscribed listener is not called', async () => {
    const w = quiet(server().transport);
    const listener = vi.fn();
    w.onHealthChange(listener)();
    w.start();
    await becomes(w, 'working');
    expect(listener).not.toHaveBeenCalled();
  });

  it("one failure changes nothing; the retry's failure makes it failing", async () => {
    const { transport, pulled, fail } = server();
    const w = quiet(transport, { retryMs: 20 });
    w.start();
    await becomes(w, 'working');
    const before = pulled.length;
    const runsAtChange: number[] = [];
    w.onHealthChange(() => runsAtChange.push(pulled.length - before));

    fail();
    await w.syncNow();
    await becomes(w, 'failing');
    expect(runsAtChange).toEqual([2]);

    // Five times the retry's wait: no third attempt by itself.
    await sleep(100);
    expect(pulled).toHaveLength(before + 2);
    await w.syncNow();
    await sleep(100);
    expect(pulled).toHaveLength(before + 3);
    expect(w.health).toBe('failing');
  });

  it('a run that starts first replaces the retry', async () => {
    const { transport, pulled, fail, recover } = server();
    const w = quiet(transport, { retryMs: 100 });
    w.start();
    await becomes(w, 'working');
    fail();
    await w.syncNow();
    recover();
    await w.syncNow();
    const before = pulled.length;

    // Past the retry's time, to show that it doesn't come.
    await sleep(200);
    expect(pulled).toHaveLength(before);
  });

  it('a first failure from unknown stays unknown', async () => {
    const { transport, fail } = server();
    fail();
    const w = quiet(transport);
    w.start();
    await vi.waitFor(() => expect(w.lastError).not.toBeNull());
    // Time for the run to end, to show that nothing changes.
    await sleep(20);
    expect(w.health).toBe('unknown');

    await w.syncNow();
    expect(w.health).toBe('failing');
  });

  it("a success makes it working again, and a later single failure doesn't show", async () => {
    const { transport, fail, recover } = server();
    const w = quiet(transport);
    w.start();
    await becomes(w, 'working');
    fail();
    await w.syncNow();
    await w.syncNow();
    expect(w.health).toBe('failing');

    recover();
    await w.syncNow();
    expect(w.health).toBe('working');
    fail();
    await w.syncNow();
    expect(w.health).toBe('working');
  });

  it("failures while offline don't count", async () => {
    const { transport, pulled, fail } = server();
    const w = quiet(transport, { retryMs: 20 });
    w.start();
    await becomes(w, 'working');

    vi.stubGlobal('navigator', { onLine: false });
    fail();
    await w.syncNow();
    await w.syncNow();
    expect(w.health).toBe('working');
    const before = pulled.length;
    await sleep(100); // five times the retry's wait
    expect(pulled).toHaveLength(before);
  });

  it("a retry doesn't run once the browser is offline", async () => {
    const { transport, pulled, fail } = server();
    const w = quiet(transport, { retryMs: 50 });
    w.start();
    await becomes(w, 'working');
    fail();
    await w.syncNow();
    vi.stubGlobal('navigator', { onLine: false });
    const before = pulled.length;

    await sleep(150); // three times the retry's wait
    expect(pulled).toHaveLength(before);
    expect(w.health).toBe('working');
  });

  it("a failed run that began offline doesn't count", async () => {
    let failing = false;
    const pullGate = gate();
    const transport = fakeTransport({
      pull: async (cursor) => {
        if (!failing) return page({ cursor });
        await pullGate.wait;
        throw new Error('server down');
      },
    });
    const w = quiet(transport);
    w.start();
    await becomes(w, 'working');

    failing = true;
    vi.stubGlobal('navigator', { onLine: false });
    const run = w.syncNow();
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(2));
    vi.unstubAllGlobals();
    pullGate.open();
    await run;

    await w.syncNow(); // the first that counts
    expect(w.health).toBe('working');
    await w.syncNow();
    expect(w.health).toBe('failing');
  });

  it('coming back online forgets that syncing was failing', async () => {
    const locks = fakeLocks();
    const events = new EventTarget();
    const pullGate = gate();
    let failing = true;
    const transport = fakeTransport({
      pull: async (cursor) => {
        if (failing) throw new Error('server down');
        await pullGate.wait;
        return page({ cursor });
      },
    });
    const first = quiet(transport, { locks, events });
    first.start();
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(1));
    await first.syncNow();
    const second = quiet(fakeTransport(), { locks });
    second.start();
    await becomes(second, 'failing');
    const seen = [changes(first), changes(second)];

    failing = false;
    events.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(3));
    expect(first.health).toBe('unknown');
    await becomes(second, 'unknown');

    pullGate.open();
    await becomes(second, 'working');
    expect(seen).toEqual([
      ['unknown', 'working'],
      ['unknown', 'working'],
    ]);
  });

  it("a failure before coming back online doesn't count", async () => {
    const { transport, pulled, fail } = server();
    const events = new EventTarget();
    const w = quiet(transport, { events, retryMs: 200 });
    w.start();
    await becomes(w, 'working');
    const before = pulled.length;
    const runsAtChange: number[] = [];
    w.onHealthChange(() => runsAtChange.push(pulled.length - before));

    fail();
    await w.syncNow();
    events.dispatchEvent(new Event('online'));
    // The failure before, the run on coming online, and that run's retry.
    await becomes(w, 'failing');
    expect(runsAtChange).toEqual([3]);
  });

  it("a run in progress on coming back online doesn't count if it fails", async () => {
    let failing = false;
    const pullGate = gate();
    const transport = fakeTransport({
      pull: async (cursor) => {
        if (!failing) return page({ cursor });
        await pullGate.wait;
        throw new Error('server down');
      },
    });
    const events = new EventTarget();
    const w = quiet(transport, { events });
    w.start();
    await becomes(w, 'working');

    failing = true;
    const run = w.syncNow();
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(2));
    events.dispatchEvent(new Event('online'));
    const next = w.syncNow(); // joins the run that `online` asked for
    pullGate.open();
    await run;
    await next;
    expect(transport.pulled).toHaveLength(3);
    expect(w.health).toBe('working');
    await w.syncNow();
    expect(w.health).toBe('failing');
  });

  it('coming back online stays paused while the session is still refused', async () => {
    const { transport, pulled, fail } = server();
    const events = new EventTarget();
    const w = quiet(transport, { events });
    fail(new SyncAuthError());
    w.start();
    await becomes(w, 'paused');
    const seen = changes(w);

    events.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(pulled).toHaveLength(2));
    await w.syncNow(); // the run above has ended once this one has
    expect(w.health).toBe('paused');
    expect(seen).toEqual([]);
  });

  it("a refused session is paused, and isn't retried", async () => {
    const { transport, pulled, fail } = server();
    const w = quiet(transport, { retryMs: 20 });
    w.start();
    await becomes(w, 'working');
    fail(new SyncAuthError());
    await w.syncNow();
    expect(w.health).toBe('paused');

    const before = pulled.length;
    await sleep(100); // five times the retry's wait
    expect(pulled).toHaveLength(before);
  });

  it('a session refused while offline shows only once online', async () => {
    const { transport, pulled, fail } = server();
    const events = new EventTarget();
    const w = quiet(transport, { events });
    w.start();
    await becomes(w, 'working');

    vi.stubGlobal('navigator', { onLine: false });
    fail(new SyncAuthError());
    await w.syncNow();
    expect(w.health).toBe('working');

    // Online, but the run fails for another reason: the worker is still paused.
    vi.unstubAllGlobals();
    fail();
    const before = pulled.length;
    events.dispatchEvent(new Event('online'));
    await becomes(w, 'paused');
    expect(pulled).toHaveLength(before + 1);
  });

  it('a sync that works ends the pause', async () => {
    const { transport, fail, recover } = server();
    const events = new EventTarget();
    const w = quiet(transport, { events, debounceMs: 10 });
    w.start();
    await becomes(w, 'working');
    fail(new SyncAuthError());
    await w.syncNow();
    expect(w.health).toBe('paused');

    recover();
    events.dispatchEvent(new Event('online'));
    await becomes(w, 'working');
    await renameDocument(db, docId, 'Renamed');
    await vi.waitFor(() => expect(transport.pushed).toHaveLength(1));
  });

  it('a run after signing out, or a change of user mid-run, changes nothing', async () => {
    let failing = true;
    const transport = fakeTransport({
      pull: async (cursor) => {
        if (failing) throw new Error('server down');
        await db.syncMeta.put({ key: 'userId', value: uuidv7() });
        return page({ cursor });
      },
    });
    const w = quiet(transport);
    w.start();
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(1));
    await w.syncNow();
    expect(w.health).toBe('failing');
    const seen = changes(w);

    failing = false;
    await w.syncNow();
    expect(transport.pulled).toHaveLength(3);
    await db.syncMeta.delete('userId');
    await w.syncNow();
    expect(transport.pulled).toHaveLength(3);
    expect(w.health).toBe('failing');
    expect(seen).toEqual([]);
  });

  it('another tab hears it on starting, and after each run', async () => {
    const locks = fakeLocks();
    const { transport, fail, recover } = server();
    const first = quiet(transport, { locks });
    first.start();
    await becomes(first, 'working');
    fail();
    await first.syncNow();
    await first.syncNow();
    expect(first.health).toBe('failing');

    const second = quiet(fakeTransport(), { locks });
    second.start();
    await becomes(second, 'failing');

    recover();
    await first.syncNow();
    await becomes(second, 'working');
    fail(new SyncAuthError());
    await first.syncNow();
    await becomes(second, 'paused');
  });

  it('another tab still hears paused after the expiry', async () => {
    const locks = fakeLocks();
    const { transport, fail } = server();
    fail(new SyncAuthError());
    const first = quiet(transport, { locks, announceMs: 20 });
    const second = quiet(fakeTransport(), { locks, healthExpiryMs: 200 });
    first.start();
    second.start();
    await becomes(second, 'paused');

    // Fifteen announcements take longer than the expiry.
    const heard: { data: unknown; second: SyncHealth }[] = [];
    const channel = listen((data) => heard.push({ data, second: second.health }));
    try {
      await vi.waitFor(() => expect(heard.length).toBeGreaterThanOrEqual(15), { timeout: 5000 });
    } finally {
      channel.close();
    }
    for (const each of heard) {
      expect(each).toEqual({ data: { type: 'health', health: 'paused' }, second: 'paused' });
    }
  });

  it('silence makes it unknown', async () => {
    const locks = fakeLocks();
    const first = quiet(server().transport, { locks, healthExpiryMs: 50 });
    first.start();
    await becomes(first, 'working');
    const second = quiet(fakeTransport(), { locks, healthExpiryMs: 50 });
    const seen = changes(second);
    second.start();

    await vi.waitFor(() => expect(seen).toEqual(['working', 'unknown']));
    // The tab that syncs knows for itself.
    expect(first.health).toBe('working');
  });

  it('the tab that takes over keeps failing until its own sync works', async () => {
    const locks = fakeLocks();
    const old = server();
    old.fail();
    const first = quiet(old.transport, { locks });
    first.start();
    await vi.waitFor(() => expect(old.pulled).toHaveLength(1));
    await first.syncNow();
    const next = server();
    next.fail();
    const second = quiet(next.transport, { locks, healthExpiryMs: 500 });
    second.start();
    await becomes(second, 'failing');
    const seen = changes(second);

    await first.stop();
    await vi.waitFor(() => expect(next.pulled).toHaveLength(1));
    // Past the expiry, which is only for tabs that aren't syncing.
    await sleep(600);
    expect(seen).toEqual([]);

    next.recover();
    await second.syncNow();
    expect(seen).toEqual(['working']);
  });

  it('messages that are not for this tab are ignored', async () => {
    const locks = fakeLocks();
    const { transport, pulled } = server();
    const first = quiet(transport, { locks });
    const second = quiet(fakeTransport(), { locks });
    first.start();
    await becomes(first, 'working');
    second.start();
    await becomes(second, 'working');
    const seen = [changes(first), changes(second)];
    const before = pulled.length;

    const channel = listen();
    try {
      for (const message of [null, 7, 'later', {}, { type: 'health' }, { type: 'other' }]) {
        channel.postMessage(message);
      }
      channel.postMessage({ type: 'health', health: 'excellent' });
      // Only the other tabs take a state; the one that syncs has its own.
      channel.postMessage({ type: 'health', health: 'failing' });
      await becomes(second, 'failing');
      // Messages arrive in order, so once this one has run, the first has seen them all.
      channel.postMessage('sync-now');
      await vi.waitFor(() => expect(pulled).toHaveLength(before + 1));
      await becomes(second, 'working');
    } finally {
      channel.close();
    }
    expect(seen).toEqual([[], ['failing', 'working']]);
  });

  it('without BroadcastChannel, the other tab stays unknown', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const locks = fakeLocks();
    const first = quiet(server().transport, { locks });
    const second = quiet(fakeTransport(), { locks });
    first.start();
    second.start();
    await becomes(first, 'working');
    await first.syncNow();
    await sleep(50); // time for a message, if there were a way to send one
    expect(second.health).toBe('unknown');
  });

  it('stop ends the retry, the announcements and the expiry', async () => {
    const locks = fakeLocks();
    const { transport, pulled, fail, recover } = server();
    const first = quiet(transport, { locks, retryMs: 50, announceMs: 20 });
    const second = quiet(fakeTransport(), { locks, healthExpiryMs: 100 });
    first.start();
    second.start();
    await becomes(second, 'working');
    await second.stop();
    // Stopped, it hears nothing, so it knows nothing.
    expect(second.health).toBe('unknown');
    const seen = changes(second);

    let heard = 0;
    const channel = listen(() => heard++);
    try {
      await vi.waitFor(() => expect(heard).toBeGreaterThan(0));
      fail();
      await first.syncNow();
      await first.stop();
      const before = pulled.length;
      await sleep(20); // messages already sent arrive
      const heardBefore = heard;
      await sleep(150); // past the retry, the expiry and seven announcements
      expect(pulled).toHaveLength(before);
      expect(heard).toBe(heardBefore);
      expect(seen).toEqual([]);
    } finally {
      channel.close();
    }

    recover();
    first.start();
    await becomes(first, 'working');
  });

  it('a run that ends after stop changes and says nothing', async () => {
    const pullGate = gate();
    const transport = fakeTransport({
      pull: async (cursor) => {
        await pullGate.wait;
        return page({ cursor });
      },
    });
    const w = quiet(transport);
    const seen = changes(w);
    w.start();
    await vi.waitFor(() => expect(transport.pulled).toHaveLength(1));
    const heard: unknown[] = [];
    const channel = listen((data) => heard.push(data));
    try {
      const stopping = w.stop();
      pullGate.open();
      await stopping;
      await sleep(20); // time for a message to arrive
      expect(seen).toEqual([]);
      expect(heard).toEqual([]);
    } finally {
      channel.close();
    }
  });

  it('a worker started again after a refused session is not paused', async () => {
    const { transport, pulled, fail } = server();
    fail(new SyncAuthError());
    const w = quiet(transport, { retryMs: 20 });
    w.start();
    await becomes(w, 'paused');
    await w.stop();

    fail();
    const before = pulled.length;
    w.start();
    // The first failure and its retry: a paused worker wouldn't have retried.
    await becomes(w, 'failing');
    expect(pulled).toHaveLength(before + 2);
  });
});
