// One of an open document's two Yjs docs, its content or its comments, saved on the device
// through content persistence (ADR 0005). Plain TypeScript so its lifecycle is testable
// without React.

import { attachPersistence, contentKey } from '@coauthor/editor/persistence';
import type { DocumentKind, Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import * as Y from 'yjs';
import { isFromServer } from '../content/content-connection';

export type ContentSession = {
  readonly doc: Y.Doc;
  /** Resolves once stored content is in `doc`; rejects if it can't load. */
  readonly loaded: Promise<void>;
  /**
   * Whether an edit failed to save and this device still lacks something of `doc` (content
   * persistence's `saveFailed`). It stays in `doc`, still syncs while connected, and is saved again.
   */
  readonly saveFailed: boolean;
  /**
   * Calls `listener` on each failed save, also while `saveFailed` is true already, and when it ends;
   * returns an unsubscribe. For useSyncExternalStore.
   */
  onSaveChange(listener: () => void): () => void;
  /** Saves now what a failed save left out; resolves whether the device has everything. */
  saveMissing(): Promise<boolean>;
  /** Which replacement of the stored content `doc` holds (`contentStamp`); 0 before it loads. */
  readonly replacement: number;
  /**
   * Calls `listener` when the stored content is replaced, here or in another tab; returns an
   * unsubscribe. `doc` still holds the old content, and is no longer saved: open a new session.
   */
  onReplaced(listener: () => void): () => void;
  /** Detaches persistence, then destroys the doc. Idempotent. */
  close(): void;
};

export function openContentSession(
  db: LocalDatabase,
  documentId: Uuid,
  kind: DocumentKind = 'content',
): ContentSession {
  const doc = new Y.Doc();
  const persistence = attachPersistence(db, doc, contentKey(documentId, kind), {
    isFromServer,
  });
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
    onSaveChange(listener) {
      const stops = [
        persistence.onSaveFailedChange(listener),
        persistence.onSaveError(() => {
          listener();
        }),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    saveMissing: () => persistence.saveMissing(),
    get replacement() {
      return persistence.replacement;
    },
    onReplaced: (listener) => persistence.onReplaced(listener),
    close() {
      if (closed) return;
      closed = true;
      // Detach first, so persistence never handles the destroyed doc.
      void persistence.detach();
      doc.destroy();
    },
  };
}
