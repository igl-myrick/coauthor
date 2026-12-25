// Which documents would lose something if this device were cleared now (sign-out design, "What
// is at risk"). Sign-out names them, and the clear itself checks the list again.

import { contentTables, waitingContent } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import { liveQuery } from 'dexie';
import type { LocalDatabase } from './database';
import { isRejectedCreate } from './records';
import { documentIdOf } from './rejected';

export type DocumentAtRisk = {
  documentId: Uuid;
  /** `null` once the document was left or deleted forever: its row is gone. */
  title: string | null;
  /** The server isn't known to have it, so clearing the device loses all of it. */
  onlyHere: boolean;
  /** The server rejected its create, so waiting can't help. */
  rejected: boolean;
  /** A copy of refused edits is kept for the user to save or discard. Waiting can't help it. */
  setAside: boolean;
  /** Something other than that copy is at risk. */
  unsent: boolean;
};

/**
 * The documents with changes the server may not have, each once: a change in the outbox, content
 * or comments not known to be uploaded, a rejected create, or a copy set aside from refused edits.
 * `unsaved` adds the open documents with edits that failed to save, which the database can't know
 * about (the content manager's `unsavedDocuments`). Joins a surrounding transaction.
 *
 * Tables are read whole and filtered here: Dexie's `filter` steps through the rows one request at a
 * time, and WebKit can take about 15 ms for each.
 */
export function documentsAtRisk(
  db: LocalDatabase,
  unsaved: readonly Uuid[] = [],
): Promise<DocumentAtRisk[]> {
  const tables = [db.documents, db.outbox, db.refusedEdits, ...contentTables(db)];
  return db.transaction('r', tables, async () => {
    // A waiting open doesn't count: losing it loses only when a document was last opened, and
    // the user changed nothing (lists design).
    const entries = (await db.outbox.toArray()).filter((entry) => entry.op !== 'userState.touch');
    const changed = new Set(entries.map(documentIdOf));
    const waiting = new Set((await waitingContent(db)).map(({ documentId }) => documentId));
    const conflicts = await db.documents.where('syncState').equals('conflict').toArray();
    const rejected = conflicts.filter(isRejectedCreate).map(({ id }) => id);

    // Without a copy, a record is only a notice.
    const copies = (await db.refusedEdits.toArray()).filter(({ copy }) => copy !== null);
    const setAside = new Set(copies.map(({ documentId }) => documentId));

    const unsent = new Set([...changed, ...waiting, ...rejected, ...unsaved]);
    const ids = [...new Set([...unsent, ...setAside])];
    const rows = await db.documents.bulkGet(ids);
    const neverSent = new Set(
      entries
        .filter((entry) => entry.op === 'document.create' && entry.attempts === 0)
        .map(documentIdOf),
    );
    return ids.flatMap((documentId, index): DocumentAtRisk[] => {
      const row = rows[index];
      if (row === undefined) {
        // Nobody can open content without a document, and one deleted before the server heard of
        // it just disappears, as the user wanted.
        if (!changed.has(documentId) || neverSent.has(documentId)) return [];
        return [
          {
            documentId,
            title: null,
            onlyHere: false,
            rejected: false,
            setAside: false,
            unsent: true,
          },
        ];
      }
      return [
        {
          documentId,
          title: row.title,
          onlyHere: row.version === 0 && row.changeSeq === null,
          rejected: isRejectedCreate(row),
          setAside: setAside.has(documentId),
          unsent: unsent.has(documentId),
        },
      ];
    });
  });
}

/**
 * Calls `onChange` with the documents at risk, now and after every change to them, in this tab or
 * another. `onError` ends it, except that a closed database only goes quiet, as Dexie's live queries
 * do. `unsaved` is read again each time, but a change to it alone isn't noticed. Returns the
 * unsubscribe.
 */
export function watchDocumentsAtRisk(
  db: LocalDatabase,
  onChange: (documents: DocumentAtRisk[]) => void,
  onError: (error: unknown) => void,
  unsaved: () => readonly Uuid[] = () => [],
): () => void {
  const subscription = liveQuery(() => documentsAtRisk(db, unsaved())).subscribe({
    next: onChange,
    error: onError,
  });
  return () => {
    subscription.unsubscribe();
  };
}
