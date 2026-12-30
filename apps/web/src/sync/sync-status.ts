// How syncing stands, for the whole tab (sync status design, §1 and §3): one object outside React
// that puts together what waits in the database, how the worker's syncs go, the open documents,
// the browser's connection and the session. The rail and the lists read it.

import type { Uuid } from '@coauthor/shared';
import {
  watchWaitingDocuments,
  type LocalDatabase,
  type SyncWorker,
  type WaitingDocument,
} from '@coauthor/sync';
import type { SessionStatusStore } from '../auth/session-status';
import type { ContentManager } from '../content/content-manager';
import { judge, syncStatus, type SyncStatus } from './sync-rules';

/** For useSyncExternalStore. */
export type SyncStatusSource = {
  /** Called when the snapshot changes, and only then; returns the unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
  /** The same object until something in it changes. `counted` alone is, too. */
  getSnapshot: () => SyncStatus;
  /**
   * Reads what waits once more, without the pause between reads. Resolves with `true` once a read
   * that began after the call is in the snapshot, or has failed; with `false` once stopped.
   */
  readNow: () => Promise<boolean>;
};

/** A check this late means the device slept or the tab was throttled. */
const ASLEEP_MS = 10_000;

/** Since when a document has been waiting with the same changes. */
type Wait = { changes: string; since: number };

/** Works out the sync status from here on, until `stop`. */
export function createSyncStatus({
  db,
  worker,
  content,
  sessionStatus,
  events = window,
  stuckMs = 30_000,
  startingMs = 30_000,
  everyMs,
  rereadMs = 5000,
}: {
  db: LocalDatabase;
  /** `null` where there is none, so nothing syncs. */
  worker: Pick<SyncWorker, 'health' | 'onHealthChange'> | null;
  content: ContentManager;
  sessionStatus: SessionStatusStore;
  /** Where `online` and `offline` fire. Default `window`. */
  events?: EventTarget;
  /** How long a document waits, online, before it is stuck. Default 30 000 ms. */
  stuckMs?: number;
  /** How long after opening the app may still be finding out how syncing goes. Default 30 000 ms. */
  startingMs?: number;
  /** At most one read of the database in this time. Default 1000 ms. */
  everyMs?: number;
  /** How long after a failed read to try again. Default 5000 ms. */
  rereadMs?: number;
}): SyncStatusSource & { stop(): void } {
  const startedAt = Date.now();
  const listeners = new Set<() => void>();
  /** The last read; `null` until the first. */
  let documents: WaitingDocument[] | null = null;
  const waits = new Map<Uuid, Wait>();
  let online = navigator.onLine;
  /** The one check that time alone calls for, and when it is due. */
  let check: { timer: ReturnType<typeof setTimeout>; due: number } | null = null;
  let snapshot = work();

  /** Looks at everything as it is now, and sets the next check. */
  function work(): SyncStatus {
    const now = Date.now();
    const cameOnline = navigator.onLine && !online;
    online = navigator.onLine;
    // Time asleep or offline isn't time spent trying. Looked at here, not only when the timer
    // fires or the `online` event comes: something else may be heard first.
    if (cameOnline || (check !== null && now > check.due + ASLEEP_MS)) waits.clear();

    const open = new Map(content.openDocuments().map((each) => [each.documentId, each]));
    const waiting = new Set<Uuid>();
    const stuck = new Set<Uuid>();
    const deadlines: number[] = [];
    for (const document of documents ?? []) {
      const { documentId } = document;
      const verdict = judge(document, open.get(documentId));
      if (verdict === 'in') continue;
      waiting.add(documentId);
      const stuckAt = waitingSince(document, now) + stuckMs;
      if (verdict === 'disconnected' || now >= stuckAt) stuck.add(documentId);
      else deadlines.push(stuckAt);
    }
    for (const documentId of waits.keys()) if (!waiting.has(documentId)) waits.delete(documentId);

    const starting = now < startedAt + startingMs;
    if (starting) deadlines.push(startedAt + startingMs);
    checkAt(deadlines, now);

    return syncStatus({
      hasSession: sessionStatus.getState().hasSession,
      online,
      health: worker?.health ?? 'none',
      waiting: documents === null ? null : waiting,
      stuck,
      starting,
    });
  }

  /** The user editing it again starts its time again: its entries, or its last saved edit, change. */
  function waitingSince({ documentId, mutationIds, content }: WaitingDocument, now: number) {
    const changes = JSON.stringify([mutationIds, content.map(({ kind, last }) => [kind, last])]);
    const wait = waits.get(documentId);
    if (wait?.changes === changes) return wait.since;
    waits.set(documentId, { changes, since: now });
    return now;
  }

  function checkAt(deadlines: number[], now: number): void {
    clearTimeout(check?.timer);
    const due = Math.min(...deadlines);
    check = deadlines.length === 0 ? null : { timer: setTimeout(update, due - now), due };
  }

  function update(): void {
    const { kind, counted } = work();
    const sameCounted = isSame(counted, snapshot.counted);
    if (kind === snapshot.kind && sameCounted) return;
    snapshot = { kind, counted: sameCounted ? snapshot.counted : counted };
    for (const listener of [...listeners]) listener();
  }

  let stopped = false;
  /** The `readNow` calls not answered yet. */
  const asked = new Set<(running: boolean) => void>();

  /** The last read failed, and the console was told. */
  let warned = false;
  let reread: ReturnType<typeof setTimeout> | undefined;
  let watch = startWatch();

  function startWatch() {
    return watchWaitingDocuments(
      db,
      (read) => {
        warned = false;
        documents = read;
        update();
      },
      (error) => {
        // The watch has ended. Without a new one, "All changes synced" could stay up for good.
        reread = setTimeout(() => {
          watch = startWatch();
        }, rereadMs);
        if (warned) return;
        warned = true;
        console.warn('Reading which documents wait to sync failed', error);
      },
      { unsaved: () => content.unsavedDocuments(), everyMs },
    );
  }

  const backOnline = () => {
    // Even if it was never seen offline, as in a tab that was frozen meanwhile.
    waits.clear();
    update();
  };
  events.addEventListener('online', backOnline);
  events.addEventListener('offline', update);
  const unsubscribes = [
    worker?.onHealthChange(update),
    sessionStatus.subscribe(update),
    content.onOpenChange(update),
    // A failed save changes nothing in the database, so the watch doesn't hear of it.
    content.onUnsavedChange(() => {
      watch.readAgain();
    }),
  ];

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    readNow: () =>
      new Promise((resolve) => {
        if (stopped) {
          resolve(false);
          return;
        }
        asked.add(resolve);
        void watch.readNow().then(() => {
          asked.delete(resolve);
          resolve(true);
        });
      }),
    /** Stops reading and listening; the last status stays. */
    stop() {
      stopped = true;
      for (const answer of asked) answer(false);
      asked.clear();
      watch.stop();
      clearTimeout(reread);
      clearTimeout(check?.timer);
      events.removeEventListener('online', backOnline);
      events.removeEventListener('offline', update);
      for (const unsubscribe of unsubscribes) unsubscribe?.();
    },
  };
}

function isSame(a: ReadonlySet<Uuid>, b: ReadonlySet<Uuid>): boolean {
  return a.size === b.size && [...a].every((documentId) => b.has(documentId));
}
