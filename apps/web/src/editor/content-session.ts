// One of an open document's two Yjs docs, its content or its comments, saved on the device
// through content persistence (ADR 0005). Plain TypeScript so its lifecycle is testable
// without React.

import { attachPersistence } from '@coauthor/editor/persistence';
import type { DocumentKind, Uuid } from '@coauthor/shared';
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

export function openContentSession(
  db: LocalDatabase,
  documentId: Uuid,
  kind: DocumentKind = 'content',
): ContentSession {
  const doc = new Y.Doc();
  // The content key is the bare document ID, and the comments' is `{id}:comments` (spec §7.1).
  const key = kind === 'content' ? documentId : `${documentId}:comments`;
  const persistence = attachPersistence(db, doc, key);
  let closed = false;
  persistence.onSaveError((error) => {
    console.warn(`Saving document ${kind} on this device failed`, error);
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
