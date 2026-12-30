// Whether a document opened without a screen is still this user's to upload (background upload
// design, "Removed meanwhile").

import { clearPersistence, contentTables } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import { signedInUserId, type LocalDatabase } from '@coauthor/sync';

/**
 * Whether the document is still on this device, and `userId` still signed in. Call it once the
 * document's content and comments have loaded, or failed to: loading adds their rows if they are
 * missing, which brings them back after a removal (leaving, purging, lost access, sign-out). If the
 * document is gone, they are cleared again, in the same transaction.
 */
export function stillHere(db: LocalDatabase, documentId: Uuid, userId: Uuid): Promise<boolean> {
  const tables = [db.documents, db.syncMeta, ...contentTables(db)];
  return db.transaction('rw', tables, async () => {
    if ((await db.documents.get(documentId)) === undefined) {
      await clearPersistence(db, documentId);
      return false;
    }
    // With its row here and someone else signed in, the content is theirs: it stays.
    return (await signedInUserId(db)) === userId;
  });
}
