// Schedules access re-checks per document (access changes design): never two at once for a
// document, one more after a burst of notifications, and retries on failure until the last
// attempt runs as `final` (which closes what it still can't check).

export type RecheckQueue = {
  /** An `access_changed` notification for the document: counted, then re-checked. */
  notify(documentId: string): void;
  /** Re-checks the document without counting a notification. */
  recheck(documentId: string): void;
  /** How many notifications the document has had (for admissions that span one). */
  count(documentId: string): number;
  /** Resolves once nothing is running, queued or waiting to retry. */
  idle(): Promise<void>;
  /** Cancels waiting retries and ignores running ones; further requests do nothing. */
  stop(): void;
};

type Entry = {
  running: boolean;
  /** Another request arrived while running. */
  again: boolean;
  /** Failed attempts so far in this round. */
  attempt: number;
  timer: ReturnType<typeof setTimeout> | null;
};

export function createRecheckQueue(opts: {
  /** Re-checks the document; resolves true when every connection was checked. */
  run: (documentId: string, final: boolean) => Promise<boolean>;
  /** The waits before each retry; a round has `retryDelays.length + 1` attempts. */
  retryDelays: readonly number[];
}): RecheckQueue {
  const { run, retryDelays } = opts;
  const entries = new Map<string, Entry>();
  const counts = new Map<string, number>();
  let waiters: (() => void)[] = [];
  let stopped = false;

  function settle(documentId: string): void {
    entries.delete(documentId);
    if (entries.size > 0) return;
    const resolved = waiters;
    waiters = [];
    for (const resolve of resolved) resolve();
  }

  function start(documentId: string, entry: Entry): void {
    entry.timer = null;
    entry.running = true;
    const final = entry.attempt >= retryDelays.length;
    void run(documentId, final)
      .catch(() => false)
      .then((ok) => {
        entry.running = false;
        if (stopped) return;
        if (entry.again) {
          entry.again = false;
          entry.attempt = 0;
          start(documentId, entry);
        } else if (ok || final) {
          settle(documentId);
        } else {
          const delay = retryDelays[entry.attempt] ?? 0;
          entry.attempt += 1;
          entry.timer = setTimeout(() => start(documentId, entry), delay);
        }
      });
  }

  function request(documentId: string): void {
    if (stopped) return;
    const entry = entries.get(documentId);
    if (!entry) {
      const created: Entry = { running: false, again: false, attempt: 0, timer: null };
      entries.set(documentId, created);
      start(documentId, created);
    } else if (entry.running) {
      entry.again = true;
    } else if (entry.timer !== null) {
      // A fresh notification needn't wait out a retry's delay.
      clearTimeout(entry.timer);
      start(documentId, entry);
    }
  }

  return {
    notify(documentId) {
      if (stopped) return;
      counts.set(documentId, (counts.get(documentId) ?? 0) + 1);
      request(documentId);
    },
    recheck: request,
    count: (documentId) => counts.get(documentId) ?? 0,
    idle() {
      if (entries.size === 0) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
    stop() {
      stopped = true;
      for (const entry of entries.values()) {
        if (entry.timer !== null) clearTimeout(entry.timer);
      }
      entries.clear();
      settle('');
    },
  };
}
