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
  /** It is in Trash, so a copy set aside can't be saved until it is restored. */
  trashed: boolean;
  /**
   * The server refused edits since `knownNotices` was read, and nothing could be kept of them.
   * They are lost already, but the user must hear of it before the notice goes too.
   */
  refused: boolean;
  /** Changes of its own are at risk: more than a copy set aside or a notice. */
  unsent: boolean;
};

export type AtRiskOptions = {
  /**
   * The open documents with edits that failed to save, which the database can't know about (the
   * content manager's `unsavedDocuments`).
   */
  unsaved?: readonly Uuid[];
  /** `noticesWithoutCopy` from before. Without it, a notice puts nothing at risk. */
  knownNotices?: readonly Uuid[];
};

/** What the user was shown about a document, and agreed to lose. */
export type Agreed = Pick<DocumentAtRisk, 'documentId' | 'setAside' | 'refused'>;

/** The IDs of the refused edits nothing was kept of: each is only a notice. */
export async function noticesWithoutCopy(db: LocalDatabase): Promise<Uuid[]> {
  return (await db.refusedEdits.toArray()).filter(({ copy }) => copy === null).map(({ id }) => id);
}

/**
 * The documents with changes the server may not have, each once: a change in the outbox, content
 * or comments not known to be uploaded, a rejected create, a copy set aside from refused edits, or
 * what `options` adds. Joins a surrounding transaction.
 *
 * Tables are read whole and filtered here: Dexie's `filter` steps through the rows one request at a
 * time, and WebKit can take about 15 ms for each.
 */
export function documentsAtRisk(
  db: LocalDatabase,
  { unsaved = [], knownNotices }: AtRiskOptions = {},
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
    const refusals = await db.refusedEdits.toArray();
    const setAside = new Set(
      refusals.filter(({ copy }) => copy !== null).map(({ documentId }) => documentId),
    );
    const refused = new Set(
      refusals
        .filter(({ id, copy }) => copy === null && knownNotices?.includes(id) === false)
        .map(({ documentId }) => documentId),
    );

    const unsent = new Set([...changed, ...waiting, ...rejected, ...unsaved]);
    const ids = [...new Set([...unsent, ...setAside, ...refused])];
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
            trashed: false,
            refused: false,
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
          trashed: row.deletedAt !== null,
          refused: refused.has(documentId),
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
  {
    unsaved = () => [],
    knownNotices,
  }: Omit<AtRiskOptions, 'unsaved'> & { unsaved?: () => readonly Uuid[] } = {},
): () => void {
  const subscription = liveQuery(() =>
    documentsAtRisk(db, { unsaved: unsaved(), ...(knownNotices && { knownNotices }) }),
  ).subscribe({
    next: onChange,
    error: onError,
  });
  return () => {
    subscription.unsubscribe();
  };
}
