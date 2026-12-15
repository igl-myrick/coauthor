// Leaving a document (managing collaborators design, "On confirm").

import type { Uuid } from '@coauthor/shared';
import { leaveDocument, type LocalDatabase } from '@coauthor/sync';
import type { ContentManager } from '../content/content-manager';

/**
 * Leaves the document: first away from it (so its editor unmounts before its doc closes),
 * then its content entry closes at once (nothing more is sent, and persistence is detached
 * before its rows are cleared), then `leaveDocument` removes it and queues `grant.leave`. If
 * that fails, the document stays on the device and listed, and the user can leave again. If
 * going home fails, nothing else happens.
 */
export async function leaveAndGo(options: {
  db: LocalDatabase;
  content: ContentManager;
  documentId: Uuid;
  goHome: () => Promise<void>;
}): Promise<void> {
  const { db, content, documentId, goHome } = options;
  try {
    await goHome();
  } catch (error) {
    // Still on the document, its editor mounted: leave nothing half done.
    console.warn('Leaving a document stopped: going home failed', error);
    return;
  }
  content.discard(documentId);
  try {
    await leaveDocument(db, documentId);
  } catch (error) {
    console.warn('Leaving a document failed', error);
  }
}
