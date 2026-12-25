// Edits the server refused because the user's role was lowered (refused edits design). They leave
// the document at once, and a copy is set aside here until the user saves or discards it.

import {
  contentKey,
  contentStamp,
  contentTables,
  replaceContent,
} from '@coauthor/editor/persistence';
import { uuidv7, type DocumentKind, type Uuid } from '@coauthor/shared';
import type * as Y from 'yjs';
import { signedInUserId, timestamp } from './context';
import type { LocalDatabase } from './database';
import { createDocument } from './documents';
import type { LoweredRole } from './records';

/**
 * The user's role when it can't write `kind` and the document is live; else null. Joins a
 * surrounding transaction.
 */
export function loweredRole(
  db: LocalDatabase,
  userId: Uuid,
  documentId: Uuid,
  kind: DocumentKind,
): Promise<LoweredRole | null> {
  return db.transaction('r', [db.documents, db.accessGrants], async () => {
    const document = await db.documents.get(documentId);
    if (!document || document.deletedAt !== null || document.purgedAt !== null) return null;
    const grant = await db.accessGrants.get(['document', documentId, 'user', userId]);
    if (!grant || grant.revokedAt !== null) return null;
    if (grant.role === 'viewer') return 'viewer';
    return grant.role === 'commenter' && kind === 'content' ? 'commenter' : null;
  });
}

/**
 * Swaps in the server's version of the content or comments and records what was refused, in one
 * transaction. Returns false, writing nothing, if the user, the document or the lowered role no
 * longer holds, or the content changed since `since`.
 */
export function resetToServer(
  db: LocalDatabase,
  reset: {
    userId: Uuid;
    documentId: Uuid;
    kind: DocumentKind;
    server: Y.Doc;
    /** `contentStamp` from before the refused edits were read. */
    since: { replacement: number; lastOwn: number };
    /** Null when nothing visible was lost: no record. */
    refused: { copy: Uint8Array; comments: 0 } | { copy: null; comments: number } | null;
  },
): Promise<boolean> {
  const { userId, documentId, kind, server, since, refused } = reset;
  const key = contentKey(documentId, kind);
  const tables = [
    db.syncMeta,
    db.documents,
    db.accessGrants,
    db.refusedEdits,
    ...contentTables(db),
  ];
  return db.transaction('rw', tables, async () => {
    if ((await signedInUserId(db)) !== userId) return false;
    const role = await loweredRole(db, userId, documentId, kind);
    if (role === null) return false;
    const now = await contentStamp(db, key);
    if (now.replacement !== since.replacement || now.lastOwn !== since.lastOwn) return false;

    await replaceContent(db, key, server);
    if (refused !== null) {
      const allowCopies = (await db.documents.get(documentId))?.allowCopies === true;
      await db.refusedEdits.add({
        id: uuidv7(),
        documentId,
        kind,
        role,
        refusedAt: timestamp(),
        copy: allowCopies ? refused.copy : null,
        comments: refused.comments,
      });
    }
    return true;
  });
}

/**
 * Creates the copy as a document and deletes the record, together or not at all. Returns the new
 * ID, or null, creating nothing, if the record is gone: another tab may have saved or discarded it.
 */
export function saveSetAside(
  db: LocalDatabase,
  id: Uuid,
  input: { title: string; content: Y.Doc },
): Promise<Uuid | null> {
  // `createDocument`'s own transaction joins this one, which therefore includes its tables.
  const tables = [
    db.refusedEdits,
    db.documents,
    db.accessGrants,
    db.outbox,
    db.syncMeta,
    ...contentTables(db),
  ];
  return db.transaction('rw', tables, async () => {
    if ((await db.refusedEdits.get(id)) === undefined) return null;
    const created = await createDocument(db, input);
    await db.refusedEdits.delete(id);
    return created;
  });
}

/** Forgets these records. IDs already gone are ignored. */
export function discardSetAside(db: LocalDatabase, ids: readonly Uuid[]): Promise<void> {
  return db.refusedEdits.bulkDelete([...ids]);
}
