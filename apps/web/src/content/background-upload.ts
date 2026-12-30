// Uploads the changes waiting in documents nobody has open (background upload design, "The
// uploader"). One tab per database does it, a round at a time.

import { contentKey, waitingContent, type WaitingContent } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import { signedInUserId, type LocalDatabase } from '@coauthor/sync';
import type { ContentManager } from './content-manager';
import { warnUnlessClosing } from './warn-unless-closing';

export type BackgroundUpload = {
  /**
   * Looks for work now, or asks the tab that holds the lock to. A round in progress is followed by
   * one more.
   */
  uploadNow(): void;
  /** Starts no more uploads and releases the lock. */
  stop(): Promise<void>;
};

/** What tabs send each other: "look for work now". Anything else is another version's. */
const UPLOAD_NOW = 'upload-now';

/** What a refused doc looked like. While it all holds, the server would refuse it again. */
type Refusal = {
  /** The doc's highest update row number. */
  last: number;
  /** A restore moves the document's `changeSeq`, and a role change the user's own grant's. */
  documentChangeSeq: number;
  grantChangeSeq: number | null;
};

/** Starts it. `null`, with one warning, without Web Locks. */
export function startBackgroundUpload(options: {
  db: LocalDatabase;
  content: Pick<ContentManager, 'uploadInBackground' | 'onReleased'>;
  locks?: Pick<LockManager, 'request' | 'query'> | undefined;
  events?: EventTarget; // default window
  intervalMs?: number; // default 30_000
  concurrency?: number; // default 3
}): BackgroundUpload | null {
  const { db, content, intervalMs = 30_000, concurrency = 3 } = options;
  // `navigator.locks` is undefined outside a secure context, whatever its type says.
  const locks = 'locks' in options ? options.locks : (navigator.locks as LockManager | undefined);
  if (locks === undefined) {
    console.warn(
      'Uploading closed documents is off: Web Locks need a secure context (HTTPS or localhost).',
    );
    return null;
  }
  const events = options.events ?? window;

  let holding = false;
  let stopped = false;
  let running = false;
  /** A trigger arrived during the round in progress: one more follows it. */
  let again = false;
  /** By content key. Forgotten with the page. */
  const refusals = new Map<string, Refusal>();
  /** Documents whose content can't be loaded: left until the app restarts. */
  const unreadable = new Set<Uuid>();

  function stillRefused(waiting: WaitingContent, now: Omit<Refusal, 'last'>): boolean {
    const refusal = refusals.get(contentKey(waiting.documentId, waiting.kind));
    return (
      refusal !== undefined &&
      refusal.last === waiting.last &&
      refusal.documentChangeSeq === now.documentChangeSeq &&
      refusal.grantChangeSeq === now.grantChangeSeq
    );
  }

  /** Uploads one document with changes waiting, unless it is to be left alone for now. */
  async function upload(
    lockManager: Pick<LockManager, 'query'>,
    userId: Uuid,
    documentId: Uuid,
    waiting: WaitingContent[],
  ): Promise<void> {
    if (unreadable.has(documentId)) return;
    const documentChangeSeq = (await db.documents.get(documentId))?.changeSeq;
    // The server doesn't have it: its create hasn't synced, or was rejected.
    if (documentChangeSeq === undefined || documentChangeSeq === null) return;
    const grant = await db.accessGrants.get(['document', documentId, 'user', userId]);
    // Read before the upload, so a change that arrives during it brings another try.
    const now = { documentChangeSeq, grantChangeSeq: grant?.changeSeq ?? null };
    if (waiting.every((each) => stillRefused(each, now))) return;
    // Open in a tab, it uploads itself.
    const { held = [] } = await lockManager.query();
    if (held.some((lock) => lock.name === `coauthor-open:${db.name}:${documentId}`)) return;
    // Last, so that little comes between these checks and the upload. A removal still can: the
    // manager checks again once it has opened the document.
    const [row, current] = await Promise.all([db.documents.get(documentId), signedInUserId(db)]);
    if (row === undefined || current !== userId || stopped) return;

    const outcome = await content.uploadInBackground(documentId, userId);
    if (outcome.kind === 'unreadable') unreadable.add(documentId);
    if (outcome.kind !== 'finished' || outcome.refused.length === 0) return;
    // A doc can also be left waiting without being refused (someone typed meanwhile): the
    // next round takes it.
    for (const each of await waitingContent(db)) {
      if (each.documentId !== documentId || !outcome.refused.includes(each.kind)) continue;
      refusals.set(contentKey(each.documentId, each.kind), { last: each.last, ...now });
    }
  }

  /** One look for work. Never rejects. */
  async function runRound(lockManager: Pick<LockManager, 'query'>): Promise<void> {
    let failure: { error: unknown } | undefined;
    const fail = (error: unknown) => {
      failure ??= { error };
    };
    try {
      const userId = await signedInUserId(db);
      if (userId === undefined) return;
      const documents = new Map<Uuid, WaitingContent[]>();
      for (const each of await waitingContent(db)) {
        documents.set(each.documentId, [...(documents.get(each.documentId) ?? []), each]);
      }
      // Each worker takes the next document from the one iterator they share.
      const queue = documents.entries();
      const work = async () => {
        for (const [documentId, waiting] of queue) {
          if (stopped) return;
          await upload(lockManager, userId, documentId, waiting).catch(fail);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, work));
    } catch (error) {
      fail(error);
    }
    // After `stop`, expected: the database may have closed for an upgrade.
    if (failure !== undefined && !stopped) {
      warnUnlessClosing('Uploading changes in closed documents failed', failure.error);
    }
  }

  async function runRounds(lockManager: Pick<LockManager, 'query'>): Promise<void> {
    running = true;
    do {
      again = false;
      await runRound(lockManager);
    } while (again && !stopped);
    running = false;
  }

  function uploadNow(): void {
    if (stopped || locks === undefined) return;
    if (!holding) channel?.postMessage(UPLOAD_NOW);
    else if (running) again = true;
    else void runRounds(locks);
  }

  const channel = openChannel(`coauthor-upload:${db.name}`);
  channel?.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
    // The one that holds the lock looks; the others would only pass it on.
    if (holding && data === UPLOAD_NOW) uploadNow();
  });
  // Closed soon after typing, a document still counts as waiting, though the server may have it
  // all: only an upload finds out. Offline, coming back online looks.
  const stopListening = content.onReleased(() => {
    if (navigator.onLine) uploadNow();
  });

  const abort = new AbortController();
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  let removeTriggers: () => void = () => undefined;

  function addTriggers(): void {
    const interval = setInterval(() => {
      if (navigator.onLine) uploadNow();
    }, intervalMs);
    events.addEventListener('focus', uploadNow);
    events.addEventListener('online', uploadNow);
    removeTriggers = () => {
      clearInterval(interval);
      events.removeEventListener('focus', uploadNow);
      events.removeEventListener('online', uploadNow);
    };
  }

  const lock = locks
    .request(`coauthor-upload:${db.name}`, { signal: abort.signal }, () => {
      if (stopped) return undefined;
      holding = true;
      addTriggers();
      uploadNow();
      return held;
    })
    .then(
      () => undefined,
      (error: unknown) => {
        // `stop` withdrew the request while it was waiting.
        if (abort.signal.aborted) return;
        console.warn('Holding the upload lock failed', error);
      },
    );

  return {
    uploadNow,
    stop() {
      stopped = true;
      abort.abort();
      stopListening();
      channel?.close();
      removeTriggers();
      release();
      return lock;
    },
  };
}

/** Some browsers, and some test environments, have no `BroadcastChannel`. */
function openChannel(name: string): BroadcastChannel | null {
  const Channel = (globalThis as Partial<typeof globalThis>).BroadcastChannel;
  return Channel === undefined ? null : new Channel(name);
}
