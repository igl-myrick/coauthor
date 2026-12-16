import { restoreDocument, type DocumentRecord, type LocalDatabase } from '@coauthor/sync';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { displayTitle } from '../documents/display-title';

/**
 * Restores an open document from Trash (Trash design, "The owner's read-only view"). The live
 * row then takes the banner away, with its button; `failure` says when the write failed, until
 * the next try.
 */
export function useRestore({
  db,
  document,
  announce,
  focusAfter,
}: {
  db: LocalDatabase;
  document: DocumentRecord;
  announce: (text: string) => void;
  /** Takes focus once the banner's button has gone, if focus went with it. */
  focusAfter: RefObject<HTMLElement | null>;
}): { restore: () => void; failure: string | null } {
  const [failure, setFailure] = useState<string | null>(null);
  // From the press until the row is live again, or the write fails.
  const restoring = useRef(false);

  const trashed = document.deletedAt !== null;
  useEffect(() => {
    if (trashed || !restoring.current) return;
    restoring.current = false;
    const active = window.document.activeElement;
    if (active === null || active === window.document.body) focusAfter.current?.focus();
  }, [trashed, focusAfter]);

  const restore = () => {
    if (restoring.current) return;
    restoring.current = true;
    setFailure(null);
    const title = displayTitle(document.title);
    restoreDocument(db, document.id).then(
      () => {
        announce(`Restored "${title}"`);
      },
      (error: unknown) => {
        console.warn('Restoring a document failed', error);
        restoring.current = false;
        setFailure(`Couldn't restore "${title}". Try again.`);
      },
    );
  };

  // Restored some other way since (another tab or device): nothing is left to try again.
  return { restore, failure: trashed ? failure : null };
}
