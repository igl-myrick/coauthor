// One open document's content: its `Y.Doc`, saved on the device through content persistence
// (ADR 0005). Plain TypeScript so its lifecycle is testable without React; task 2.3b adds the
// Hocuspocus provider here, closed first.

import { attachPersistence } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import * as Y from 'yjs';

export type ContentSession = {
  readonly doc: Y.Doc;
  /** Resolves once stored content is in `doc`; rejects if it can't load. */
  readonly loaded: Promise<void>;
  /**
   * Whether saving an edit on this device has failed since it loaded (content persistence's
   * `saveFailed`). The edit stays in `doc` and still syncs while connected.
   */
  readonly saveFailed: boolean;
  /** Calls `listener` on each failed save; returns an unsubscribe. For useSyncExternalStore. */
  onSaveFailed(listener: () => void): () => void;
  /** Detaches persistence, then destroys the doc. Idempotent. */
  close(): void;
};

export function openContentSession(db: LocalDatabase, documentId: Uuid): ContentSession {
  const doc = new Y.Doc();
  // The content key is the bare document ID (spec §7.1).
  const persistence = attachPersistence(db, doc, documentId);
  let closed = false;
  persistence.onSaveError((error) => {
    console.warn('Saving document content on this device failed', error);
  });

  return {
    doc,
    loaded: persistence.whenSynced,
    get saveFailed() {
      return persistence.saveFailed;
    },
    onSaveFailed(listener) {
      return persistence.onSaveError(() => {
        listener();
      });
    },
    close() {
      if (closed) return;
      closed = true;
      // Detach first, so persistence never handles the destroyed doc.
      void persistence.detach();
      doc.destroy();
    },
  };
}
