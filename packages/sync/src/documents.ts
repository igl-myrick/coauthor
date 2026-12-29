// Repository functions for documents (spec §6.2). Each call changes the local rows and
// queues its outbox entry in one transaction; the UI never waits on the network.

import type { Table } from 'dexie';
import { clearPersistence, contentTables, saveContent } from '@coauthor/editor/persistence';
import { uuidv7, type Timestamp, type Uuid } from '@coauthor/shared';
import { currentUserId, pending, timestamp, withSync } from './context';
import type { LocalDatabase } from './database';
import { DocumentNotFoundError } from './errors';
import { enqueue } from './outbox';
import type { DocumentRecord } from './records';
import type * as Y from 'yjs';

/**
 * The document, read inside the caller's transaction. Throws `DocumentNotFoundError` if
 * it is not on this device. Internal to the package.
 */
export async function loadDocument(db: LocalDatabase, id: Uuid): Promise<DocumentRecord> {
  const doc = await db.documents.get(id);
  if (doc === undefined) throw new DocumentNotFoundError(id);
  return doc;
}

/** The tables a transaction that calls `removeDocumentLocally` must include. */
export function removalTables(db: LocalDatabase) {
  return [
    db.documents,
    db.accessGrants,
    db.documentUserState,
    db.outbox,
    db.syncMeta,
    db.rejectedChanges,
    db.refusedEdits,
    ...contentTables(db),
  ];
}

/**
 * Removes the document from this device: its row, every local grant on it, the user's
 * state row, its rejected changes, its refused edits and both of its content docs (spec §2;
 * ADR 0005). Must run inside a transaction over `removalTables(db)`. Internal to the package.
 */
export async function removeDocumentLocally(
  db: LocalDatabase,
  id: Uuid,
  userId: Uuid,
): Promise<void> {
  await db.documents.delete(id);
  await db.accessGrants.where('[resourceType+resourceId]').equals(['document', id]).delete();
  await db.documentUserState.delete([userId, id]);
  await db.rejectedChanges.where('documentId').equals(id).delete();
  await db.refusedEdits.where('documentId').equals(id).delete();
  await clearPersistence(db, id);
}

/** Deletes a document forever, and clears it from this device at once. */
export function purgeDocument(db: LocalDatabase, id: Uuid): Promise<void> {
  return db.transaction('rw', removalTables(db), async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    const doc = await loadDocument(db, id);
    await removeDocumentLocally(db, id, userId);
    await enqueue(
      db,
      { op: 'document.purge', entityId: id, payload: { id }, baseVersion: doc.version },
      now,
    );
  });
}

/**
 * Creates a document and its owner grant. Content initializes lazily, unless `content` is given
 * (a copy): then it is saved in the same transaction, so the document and its content are stored
 * together or not at all. Returns the new ID.
 */
export function createDocument(
  db: LocalDatabase,
  input: { title: string; allowCopies?: boolean; content?: Y.Doc },
): Promise<Uuid> {
  const tables: Table[] = [db.documents, db.accessGrants, db.outbox, db.syncMeta];
  if (input.content) tables.push(...contentTables(db));
  return db.transaction('rw', tables, async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    const id = uuidv7();
    const ownerGrantId = uuidv7();
    const allowCopies = input.allowCopies ?? true;

    await db.documents.add({
      id,
      title: input.title,
      allowCopies,
      createdAt: now,
      updatedAt: now,
      contentEditedAt: null,
      deletedAt: null,
      deletedBy: null,
      purgedAt: null,
      version: 0,
      changeSeq: null,
      ...pending(),
    });
    // As `_m_document_create` writes it.
    await db.accessGrants.add({
      id: ownerGrantId,
      resourceType: 'document',
      resourceId: id,
      principalType: 'user',
      principalId: userId,
      role: 'owner',
      sourceLinkId: null,
      grantedBy: userId,
      createdAt: now,
      updatedAt: now,
      revokedAt: null,
      version: 0,
      changeSeq: null,
      ...pending(),
    });
    if (input.content) await saveContent(db, id, input.content);
    await enqueue(
      db,
      {
        op: 'document.create',
        entityId: id,
        payload: { id, title: input.title, allowCopies, ownerGrantId },
        baseVersion: null,
      },
      now,
    );
    return id;
  });
}

/** Renames a document. Combines with an unsent update. */
export function renameDocument(db: LocalDatabase, id: Uuid, title: string): Promise<void> {
  return updateDocument(db, id, { title });
}

/** Sets whether others may copy the document. Combines with an unsent update. */
export function setAllowCopies(db: LocalDatabase, id: Uuid, allowCopies: boolean): Promise<void> {
  return updateDocument(db, id, { allowCopies });
}

/** Moves a document to Trash. */
export function trashDocument(db: LocalDatabase, id: Uuid): Promise<void> {
  return changeDocument(db, id, (doc, now, userId) => ({
    row: { ...doc, deletedAt: now, deletedBy: userId },
    entry: { op: 'document.trash', entityId: id, payload: { id }, baseVersion: doc.version },
  }));
}

/** Restores a document from Trash. */
export function restoreDocument(db: LocalDatabase, id: Uuid): Promise<void> {
  return changeDocument(db, id, (doc) => ({
    row: { ...doc, deletedAt: null, deletedBy: null },
    entry: { op: 'document.restore', entityId: id, payload: { id }, baseVersion: doc.version },
  }));
}

function updateDocument(
  db: LocalDatabase,
  id: Uuid,
  patch: { title?: string; allowCopies?: boolean },
): Promise<void> {
  return changeDocument(db, id, (doc) => ({
    row: { ...doc, ...patch },
    entry: {
      op: 'document.update',
      entityId: id,
      payload: { id, patch },
      baseVersion: doc.version,
    },
  }));
}

type DocumentEntry = Extract<
  Parameters<typeof enqueue>[1],
  { op: 'document.update' | 'document.trash' | 'document.restore' }
>;

/** Loads the document, writes its changed row (pending, `updatedAt` now) and queues the entry. */
function changeDocument(
  db: LocalDatabase,
  id: Uuid,
  change: (
    doc: DocumentRecord,
    now: Timestamp,
    userId: Uuid,
  ) => { row: DocumentRecord; entry: DocumentEntry },
): Promise<void> {
  return db.transaction('rw', [db.documents, db.outbox, db.syncMeta], async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    const doc = await loadDocument(db, id);
    const { row, entry } = change(doc, now, userId);
    await db.documents.put(withSync({ ...row, updatedAt: now }, pending(doc)));
    await enqueue(db, entry, now);
  });
}
