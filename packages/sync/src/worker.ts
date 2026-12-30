// The sync worker: runs, triggers, pausing, and one worker per origin (sync worker design,
// "One worker per origin", "A run", "Triggers", "Pausing on a missing session", "Errors
// and state"), and how syncing is going, in every tab (sync status design, §2).

import { Dexie, liveQuery } from 'dexie';
import { signedInUserId } from './context';
import type { LocalDatabase } from './database';
import { UserChangedError } from './errors';
import { parseMessage, post, type SyncHealth } from './health';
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
  /** How long after a first failure to try again, once. Default 5 000 ms. */
  retryMs?: number;
  /** How often the worker holding the lock tells the others its `health`. Default 60 000 ms. */
  announceMs?: number;
  /** How long the others believe what they last heard. Default 180 000 ms. */
  healthExpiryMs?: number;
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
  /** How syncing is going, here or in the tab that syncs. `'unknown'` while stopped. */
  readonly health: SyncHealth;
  /** Called after each change of `health`; returns the unsubscribe function. */
  onHealthChange(listener: () => void): () => void;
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
  /** Where workers talk to the one holding the lock; `null` without `BroadcastChannel`. */
  channel: BroadcastChannel | null;
};

/** How a run ended. `'nothing'`: signed out, or the user changed, which says nothing. */
type Outcome = 'worked' | 'failed' | 'refused' | 'nothing';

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
  const retryMs = options.retryMs ?? 5_000;
  const announceMs = options.announceMs ?? 60_000;
  const healthExpiryMs = options.healthExpiryMs ?? 180_000;
  const events = options.events === undefined ? defaultEvents() : options.events;

  let lastError: Error | null = null;
  /**
   * Set by `SyncAuthError`: the interval, the outbox trigger and the retry do nothing until
   * `syncNow`, or until a run that focus or coming online started works.
   */
  let paused = false;
  let session: Session | null = null;
  let running: Promise<void> | null = null;
  /**
   * The one run that follows the run in progress, when a trigger asked for it. `tries` is
   * whether any of its triggers may run while paused.
   */
  let followUp: (Deferred & { tries: boolean }) | null = null;

  let health: SyncHealth = 'unknown';
  const healthListeners = new Set<() => void>();
  /**
   * Failed runs in a row, since this worker got the lock or the browser came back online.
   * Those while offline don't count.
   */
  let failures = 0;
  /** The run in progress was offline for some of its time, so its failure doesn't count. */
  let ranOffline = false;
  /** The one more try after a first failure. */
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** Without the lock: when what was last heard is too old to believe. */
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function setHealth(next: SyncHealth): void {
    if (next === health) return;
    health = next;
    for (const listener of [...healthListeners]) listener();
  }

  /** Tells the other tabs. Only the lock holder's word counts, so only it speaks. */
  function announce(s: Session): void {
    if (s.holding) post(s.channel, { type: 'health', health });
  }

  /** Takes the word of the tab that syncs, for a while: a browser can freeze that tab. */
  function hear(heard: SyncHealth): void {
    clearTimeout(expiry);
    expiry = setTimeout(() => setHealth('unknown'), healthExpiryMs);
    setHealth(heard);
  }

  /** What a run of `s` that has just ended says about how syncing is going. */
  function record(s: Session, outcome: Outcome): void {
    // Stopped meanwhile: another tab may hold the lock by now, and speaks for itself.
    if (!s.holding || outcome === 'nothing') return;
    if (outcome === 'worked') {
      failures = 0;
      paused = false;
      setHealth('working');
    } else {
      if (outcome === 'refused') paused = true;
      if (!ranOffline && !offline()) recordFailure();
    }
    announce(s);
  }

  function recordFailure(): void {
    // Also when this run failed for another reason: the worker is still paused.
    if (paused) {
      setHealth('paused');
      return;
    }
    failures += 1;
    if (failures > 1) {
      setHealth('failing');
      return;
    }
    // One lost request shows nothing. Trying again soon tells it from an outage.
    retry = setTimeout(() => {
      if (!paused && !offline()) runInBackground('background');
    }, retryMs);
  }

  /** Push, then pull (and reset when the server asks). Throws only `DatabaseClosedError`. */
  async function runOnce(): Promise<Outcome> {
    try {
      const userId = await signedInUserId(db);
      if (userId === undefined) return 'nothing';
      await pushAll(db, server, userId);
      // `'held'`: a protected row stopped the pull; the next trigger pulls again.
      if ((await pullAll(db, server, userId, pullLimit)) === 'reset') {
        await resetAll(db, server, userId, pullLimit);
      }
      lastError = null;
      return 'worked';
    } catch (error) {
      if (error instanceof Dexie.DatabaseClosedError) throw error;
      // Signed out or switched user mid-run: nothing was written, and nothing went wrong.
      if (error instanceof UserChangedError) return 'nothing';
      lastError = error instanceof Error ? error : new Error(String(error));
      return error instanceof SyncAuthError ? 'refused' : 'failed';
    }
  }

  function beginRun(s: Session): Promise<void> {
    clearTimeout(retry); // this run is the next try
    ranOffline = offline();
    const run = runOnce()
      .then((outcome) => record(s, outcome))
      .finally(() => {
        running = null;
        const next = followUp;
        followUp = null;
        if (next === null) return;
        // Stopped meanwhile, or paused by this run with only the interval or the outbox asking.
        if (session?.holding !== true || (paused && !next.tries)) next.resolve();
        else beginRun(session).then(next.resolve, next.reject);
      });
    running = run;
    return run;
  }

  /** Runs now, or once after the run in progress. Does nothing without the lock. */
  function requestRun(trigger: Trigger): Promise<void> {
    if (session?.holding !== true) return Promise.resolve();
    if (running === null) return beginRun(session);
    followUp ??= { ...deferred(), tries: false };
    if (trigger === 'try') followUp.tries = true;
    return followUp.promise;
  }

  /** A trigger's run: nobody awaits it, so a closed database is not reported. */
  function runInBackground(trigger: Trigger): void {
    requestRun(trigger).catch(() => undefined);
  }

  const tryRun = () => runInBackground('try');

  function addTriggers(s: Session): () => void {
    const interval = setInterval(() => {
      if (!paused && !offline()) runInBackground('background');
    }, intervalMs);
    // Whatever the worker is doing: a paused one has no runs to announce.
    const announcing = setInterval(() => announce(s), announceMs);

    // Failures from before may only have been the connection, noticed late. So coming back
    // never starts with "failing": the runs from here on decide.
    const backOnline = () => {
      failures = 0;
      ranOffline = true;
      if (health === 'failing') {
        setHealth('unknown');
        announce(s);
      }
      tryRun();
    };
    events?.addEventListener('focus', tryRun);
    events?.addEventListener('online', backOnline);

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
      clearInterval(announcing);
      clearTimeout(retry);
      events?.removeEventListener('focus', tryRun);
      events?.removeEventListener('online', backOnline);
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
      s.channel?.addEventListener('message', (event: MessageEvent<unknown>) => {
        const message = parseMessage(event.data);
        if (message === null || abort.signal.aborted) return;
        if (message.type === 'health') {
          // The holder knows for itself: this is from before it got the lock.
          if (!s.holding) hear(message.health);
        } else if (s.holding) {
          if (message.type === 'ask-health') {
            announce(s);
          } else {
            paused = false;
            tryRun();
          }
        }
      });
      post(s.channel, { type: 'ask-health' });
      const granted = locks.request(`coauthor-sync:${db.name}`, { signal: abort.signal }, () => {
        if (abort.signal.aborted) return undefined;
        s.holding = true;
        // What was heard stands until this tab's own runs say otherwise.
        clearTimeout(expiry);
        failures = 0;
        paused = false;
        s.removeTriggers = addTriggers(s);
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
      clearTimeout(expiry);
      // From here on nothing is heard.
      setHealth('unknown');
      while (running !== null) await running.catch(() => undefined);
      s.release();
      await s.lock;
    },

    syncNow() {
      if (session !== null && !session.holding) post(session.channel, { type: 'sync-now' });
      paused = false;
      return requestRun('try');
    },

    get lastError() {
      return lastError;
    },

    get health() {
      return health;
    },

    onHealthChange(listener) {
      // Wrapped, so the same function given twice is called, and removed, once for each.
      const entry = () => listener();
      healthListeners.add(entry);
      return () => healthListeners.delete(entry);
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
