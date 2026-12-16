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
