// The sync worker: runs, triggers, pausing, and one worker per origin (sync worker design,
// "One worker per origin", "A run", "Triggers", "Pausing on a missing session", "Errors
// and state").

import { Dexie, liveQuery } from 'dexie';
import { signedInUserId } from './context';
import type { LocalDatabase } from './database';
import { UserChangedError } from './errors';
import { pullAll } from './pull';
import { pushAll } from './push';
import { resetAll } from './reset';
import { withTimeLimit } from './time-limit';
import { SyncAuthError, type SyncTransport } from './transport';

export type SyncWorkerOptions = {
  /** How often to run while online. Default 30 000 ms. */
  intervalMs?: number;
  /** How long after a local write to run, so a burst goes out as one batch. Default 100 ms. */
  debounceMs?: number;
  /** The page size asked of the server. Default 500, the server's default. */
  pullLimit?: number;
  /** How long a request may take before it is given up. Default 30 000 ms. */
  requestTimeoutMs?: number;
  /** Default `navigator.locks`. `start()` throws if neither is available. */
  locks?: Pick<LockManager, 'request'>;
  /** Where `focus` and `online` fire. Default `globalThis` when it is an event target, else none. */
  events?: EventTarget | null;
};

export type SyncWorker = {
  /** Asks for the lock and returns at once. Holding it, runs once, then on every trigger. */
  start(): void;
  /** Removes the triggers, waits for a run in progress, then releases (or withdraws) the lock. */
  stop(): Promise<void>;
  /**
   * Runs once, or after the run in progress, and resolves when that run is done. Clears a
   * pause. When another worker on this database holds the lock (another tab), asks that one to
   * do the same and resolves at once. Rejects only when the database is closed.
   */
  syncNow(): Promise<void>;
  /** The last run's error, or `null` once a run completes. A user switch is not recorded. */
  readonly lastError: Error | null;
};

/** From `start()` to `stop()`. */
type Session = {
  abort: AbortController;
  /** Releases the lock, once held. */
  release: () => void;
  /** Settles when the lock is released, or the request withdrawn. */
  lock: Promise<void>;
  holding: boolean;
  removeTriggers: () => void;
  /** Where workers ask the one holding the lock to run; `null` without `BroadcastChannel`. */
  channel: BroadcastChannel | null;
};

/** The one message workers send each other: "run, as if `syncNow` had been called on you". */
const SYNC_NOW = 'sync-now';

type Deferred = { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void };

/**
 * What asks for a run. While paused, only `'try'` (start, `syncNow`, focus, online) runs;
 * `'background'` (the interval, the outbox trigger) does not (design, "Pausing").
 */
type Trigger = 'try' | 'background';

export function createSyncWorker(
  db: LocalDatabase,
  transport: SyncTransport,
  options: SyncWorkerOptions = {},
): SyncWorker {
  const intervalMs = options.intervalMs ?? 30_000;
  const debounceMs = options.debounceMs ?? 100;
  const pullLimit = options.pullLimit ?? 500;
  const server = withTimeLimit(transport, options.requestTimeoutMs ?? 30_000);
  const events = options.events === undefined ? defaultEvents() : options.events;

  let lastError: Error | null = null;
  /** Set by `SyncAuthError`: the interval and the outbox trigger do nothing until `syncNow`. */
  let paused = false;
  let session: Session | null = null;
  let running: Promise<void> | null = null;
  /**
   * The one run that follows the run in progress, when a trigger asked for it. `tries` is
   * whether any of its triggers may run while paused.
   */
  let followUp: (Deferred & { tries: boolean }) | null = null;

  /** Push, then pull (and reset when the server asks). Throws only `DatabaseClosedError`. */
  async function runOnce(): Promise<void> {
    try {
      const userId = await signedInUserId(db);
      if (userId === undefined) return;
      await pushAll(db, server, userId);
      // `'held'`: a protected row stopped the pull; the next trigger pulls again.
      if ((await pullAll(db, server, userId, pullLimit)) === 'reset') {
        await resetAll(db, server, userId, pullLimit);
      }
      lastError = null;
    } catch (error) {
      if (error instanceof Dexie.DatabaseClosedError) throw error;
      // Signed out or switched user mid-run: nothing was written, and nothing went wrong.
      if (error instanceof UserChangedError) return;
      if (error instanceof SyncAuthError) paused = true;
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }

  function beginRun(): Promise<void> {
    const run = runOnce().finally(() => {
      running = null;
      const next = followUp;
      followUp = null;
      if (next === null) return;
      // Stopped meanwhile, or paused by this run with only the interval or the outbox asking.
      if (session?.holding !== true || (paused && !next.tries)) next.resolve();
      else beginRun().then(next.resolve, next.reject);
    });
    running = run;
    return run;
  }

  /** Runs now, or once after the run in progress. Does nothing without the lock. */
  function requestRun(trigger: Trigger): Promise<void> {
    if (session?.holding !== true) return Promise.resolve();
    if (running === null) return beginRun();
    followUp ??= { ...deferred(), tries: false };
    if (trigger === 'try') followUp.tries = true;
    return followUp.promise;
  }

  /** A trigger's run: nobody awaits it, so a closed database is not reported. */
  function runInBackground(trigger: Trigger): void {
    requestRun(trigger).catch(() => undefined);
  }

  const tryRun = () => runInBackground('try');

  function addTriggers(): () => void {
    const interval = setInterval(() => {
      if (!paused && !offline()) runInBackground('background');
    }, intervalMs);

    events?.addEventListener('focus', tryRun);
    events?.addEventListener('online', tryRun);

    // A local write, in this tab or another: an unsent entry appears that the last emission
    // didn't have. (Comparing IDs, not counts: one entry sent and another written between
    // two emissions leaves the count unchanged.)
    let unsent: ReadonlySet<string> | undefined;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const subscription = liveQuery(() =>
      db.outbox.filter((entry) => entry.attempts === 0).primaryKeys(),
    ).subscribe({
      next: (ids) => {
        const previous = unsent;
        unsent = new Set(ids);
        const appeared = previous !== undefined && ids.some((id) => !previous.has(id));
        if (!appeared || paused || debounce !== undefined) return;
        debounce = setTimeout(() => {
          debounce = undefined;
          if (!paused) runInBackground('background');
        }, debounceMs);
      },
      // The database closed; there is nothing left to watch.
      error: () => undefined,
    });

    return () => {
      clearInterval(interval);
      events?.removeEventListener('focus', tryRun);
      events?.removeEventListener('online', tryRun);
      subscription.unsubscribe();
      clearTimeout(debounce);
    };
  }

  return {
    start() {
      if (session !== null) return;
      const locks =
        options.locks ?? (globalThis.navigator as Partial<Navigator> | undefined)?.locks;
      if (locks === undefined) {
        throw new Error('The sync worker needs a lock manager (navigator.locks)');
      }

      const abort = new AbortController();
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      const s: Session = {
        abort,
        release,
        lock: Promise.resolve(),
        holding: false,
        removeTriggers: () => undefined,
        channel: openChannel(`coauthor-sync:${db.name}`),
      };
      // Only the holder answers. A channel never delivers a worker's own messages to itself.
      s.channel?.addEventListener('message', (event: MessageEvent<unknown>) => {
        if (event.data !== SYNC_NOW || !s.holding) return;
        paused = false;
        tryRun();
      });
      const granted = locks.request(`coauthor-sync:${db.name}`, { signal: abort.signal }, () => {
        if (abort.signal.aborted) return undefined;
        s.holding = true;
        s.removeTriggers = addTriggers();
        tryRun();
        return held;
      });
      s.lock = granted.then(
        () => undefined,
        (error: unknown) => {
          // `stop()` withdrew the request while it was waiting.
          if (abort.signal.aborted) return;
          lastError = error instanceof Error ? error : new Error(String(error));
        },
      );
      session = s;
    },

    async stop() {
      const s = session;
      if (s === null) return;
      session = null;
      s.holding = false;
      s.abort.abort();
      s.removeTriggers();
      s.channel?.close();
      while (running !== null) await running.catch(() => undefined);
      s.release();
      await s.lock;
    },

    syncNow() {
      if (session !== null && !session.holding) session.channel?.postMessage(SYNC_NOW);
      paused = false;
      return requestRun('try');
    },

    get lastError() {
      return lastError;
    },
  };
}

function defaultEvents(): EventTarget | null {
  const target = globalThis as Partial<EventTarget>;
  return typeof target.addEventListener === 'function' ? globalThis : null;
}

/** Some browsers, and some test environments, have no `BroadcastChannel`. */
function openChannel(name: string): BroadcastChannel | null {
  const Channel = (globalThis as Partial<typeof globalThis>).BroadcastChannel;
  return Channel === undefined ? null : new Channel(name);
}

/** Only an explicit `false`: Node, and some browsers, don't report connectivity. */
function offline(): boolean {
  return (globalThis.navigator as Partial<Navigator> | undefined)?.onLine === false;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
