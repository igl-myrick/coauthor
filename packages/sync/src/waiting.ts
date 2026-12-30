// Which documents have changes on their way to the server (sync status design). The rail counts
// them, and `at-risk.ts` builds on the same rules.

import { contentTables, waitingContent, type WaitingContent } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import { Dexie, type ObservabilitySet } from 'dexie';
import type { LocalDatabase } from './database';
import { isRejectedCreate } from './records';
import { documentIdOf } from './rejected';

/**
 * The changes the server may not have, and the documents they are in. `others` are documents the
 * caller has its own reason to list. Call it inside a transaction over the documents, the outbox
 * and `contentTables`.
 *
 * Tables are read whole and filtered here: Dexie's `filter` steps through the rows one request at a
 * time, and WebKit can take about 15 ms for each.
 */
export async function localChanges(
  db: LocalDatabase,
  unsaved: readonly Uuid[],
  others: readonly Uuid[] = [],
) {
  // A waiting open doesn't count: losing it loses only when a document was last opened, and
  // the user changed nothing (lists design).
  const entries = (await db.outbox.toArray()).filter((entry) => entry.op !== 'userState.touch');
  const changed = new Set(entries.map(documentIdOf));
  const content = await waitingContent(db);
  const conflicts = await db.documents.where('syncState').equals('conflict').toArray();
  const rejected = conflicts.filter(isRejectedCreate).map(({ id }) => id);

  const unsent = new Set([
    ...changed,
    ...content.map(({ documentId }) => documentId),
    ...rejected,
    ...unsaved,
  ]);
  const ids = [...new Set([...unsent, ...others])];
  const rows = await db.documents.bulkGet(ids);
  const neverSent = new Set(
    entries
      .filter((entry) => entry.op === 'document.create' && entry.attempts === 0)
      .map(documentIdOf),
  );
  const documents = ids
    .map((documentId, index) => ({ documentId, row: rows[index] }))
    // Nobody can open content without a document, and one deleted before the server heard of it
    // just disappears, as the user wanted.
    .filter(
      ({ documentId, row }) =>
        row !== undefined || (changed.has(documentId) && !neverSent.has(documentId)),
    );
  return { entries, content, unsent, documents };
}

export type WaitingDocument = {
  documentId: Uuid;
  /** Its waiting outbox entries, oldest first; `userState.touch` never. */
  mutationIds: Uuid[];
  /** Its content and comments with changes the server isn't known to have. */
  content: Pick<WaitingContent, 'kind' | 'last'>[];
  /** Open, with an edit that failed to save on this device. */
  unsaved: boolean;
};

/**
 * The documents with changes on their way to the server, each once. A rejected create is left out,
 * as nothing in it can be sent. `unsaved` is the open documents with edits that failed to save.
 */
export function waitingDocuments(
  db: LocalDatabase,
  { unsaved = [] }: { unsaved?: readonly Uuid[] } = {},
): Promise<WaitingDocument[]> {
  return db.transaction('r', [db.documents, db.outbox, ...contentTables(db)], async () => {
    const { entries, content, documents } = await localChanges(db, unsaved);
    const oldestFirst = entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return documents
      .filter(({ row }) => !isRejectedCreate(row))
      .map(({ documentId }) => ({
        documentId,
        mutationIds: oldestFirst
          .filter((entry) => documentIdOf(entry) === documentId)
          .map(({ mutationId }) => mutationId),
        content: content
          .filter((waiting) => waiting.documentId === documentId)
          .map(({ kind, last }) => ({ kind, last })),
        unsaved: unsaved.includes(documentId),
      }));
  });
}

/**
 * Calls `onChange` with the waiting documents, now and after changes, in this tab or another,
 * reading at most once every `everyMs`: typing changes the database many times a second. A change
 * to `unsaved` alone isn't noticed, so call `readAgain` then. `readNow` doesn't wait for the pause
 * between reads, and resolves once a read that began after the call has reported or failed. After
 * `stop` it resolves at once, unless that read is under way: then when the read ends. It never
 * rejects. `onError` ends it, also for what `onChange` throws, except
 * that a closed database only goes quiet, as Dexie's live queries do.
 */
export function watchWaitingDocuments(
  db: LocalDatabase,
  onChange: (documents: WaitingDocument[]) => void,
  onError: (error: unknown) => void,
  {
    unsaved = () => [],
    everyMs = 1000,
  }: { unsaved?: () => readonly Uuid[]; everyMs?: number } = {},
): { readAgain(): void; readNow(): Promise<void>; stop(): void } {
  /** Something changed since the last read began. */
  let due = false;
  /** A read, or the pause after it, is under way; it sees to `due`. */
  let busy = false;
  let stopped = false;
  let pauseTimer: ReturnType<typeof setTimeout> | undefined;
  let endPause: () => void = () => undefined;
  /** The `readNow` calls that the next read to begin answers. */
  let asked: (() => void)[] = [];

  const readWhileDue = async () => {
    busy = true;
    while (due && !stopped) {
      due = false;
      const answering = asked;
      asked = [];
      const pause = new Promise<void>((resolve) => {
        endPause = resolve;
        pauseTimer = setTimeout(resolve, everyMs);
      });
      try {
        // A caller's transaction, if any, isn't ours to join.
        const documents = await Dexie.ignoreTransaction(() =>
          waitingDocuments(db, { unsaved: unsaved() }),
        );
        // `stop` may have been called during the read.
        if (!(stopped as boolean)) onChange(documents);
      } catch (error) {
        // From the read or from `onChange`: neither may leave the watch silently stuck.
        const name = error instanceof Error ? error.name : '';
        if (name !== 'DatabaseClosedError' && name !== 'AbortError' && !stopped) {
          stop();
          onError(error);
        }
      }
      for (const answer of answering) answer();
      await pause;
    }
    busy = false;
  };

  const readAgain = () => {
    due = true;
    if (!busy) void readWhileDue();
  };

  // Dexie names each changed part `idb://<database>/<table>/...`. It tells of `y-dexie`'s writes
  // and of other tabs' too. `all` is its word for anything, as when a page comes back from the
  // back/forward cache.
  const listener = (parts: ObservabilitySet) => {
    const ours = (part: string) => part === 'all' || part.startsWith(`idb://${db.name}/`);
    if (Object.keys(parts).some(ours)) readAgain();
  };
  const stop = () => {
    stopped = true;
    clearTimeout(pauseTimer);
    for (const answer of asked) answer();
    asked = [];
    Dexie.on.storagemutated.unsubscribe(listener);
  };

  Dexie.on('storagemutated', listener);
  readAgain();
  const readNow = () =>
    new Promise<void>((resolve) => {
      if (stopped) {
        resolve();
        return;
      }
      asked.push(resolve);
      if (busy) {
        // Also the pause after a read still under way, which may have missed the latest change.
        clearTimeout(pauseTimer);
        endPause();
      }
      readAgain();
    });
  return { readAgain, readNow, stop };
}
