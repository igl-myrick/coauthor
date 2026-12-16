// Discarding a document whose create the server rejected (rejected changes design, "Discard").

import type { Uuid } from '@coauthor/shared';
import { discardRejectedCreate, isRejectedCreate, type LocalDatabase } from '@coauthor/sync';
import type { ContentManager } from '../content/content-manager';

/**
 * Closes the document's content, then discards it: an open document would write its content
 * back while it is cleared. Returns false, with nothing closed, if its create isn't rejected
 * (any more).
 */
export async function discardDocument(
  db: LocalDatabase,
  content: Pick<ContentManager, 'discard'>,
  id: Uuid,
): Promise<boolean> {
  if (!isRejectedCreate(await db.documents.get(id))) return false;
  content.discard(id);
  return discardRejectedCreate(db, id);
}

/**
 * Leaves the open document, then discards it, as `leaveAndGo` does: first away from it, so its
 * editor unmounts before its doc closes. If that fails, nothing else happens; if the discard
 * does, the document stays on the device and listed, and can be discarded again. Never rejects.
 */
export async function discardAndGo(options: {
  db: LocalDatabase;
  content: Pick<ContentManager, 'discard'>;
  documentId: Uuid;
  /** As shown to the user. */
  title: string;
  goHome: () => Promise<void>;
  /** Says it somewhere that outlasts the document's screen. */
  announce: (text: string) => void;
}): Promise<void> {
  const { db, content, documentId, title, goHome, announce } = options;
  try {
    await goHome();
  } catch (error) {
    console.warn('Discarding a document stopped: going home failed', error);
    return;
  }
  try {
    if (await discardDocument(db, content, documentId)) announce(`Discarded "${title}"`);
  } catch (error) {
    console.warn('Discarding a document failed', error);
  }
}
