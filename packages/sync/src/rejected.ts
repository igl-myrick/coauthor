// Changes the server rejected, kept until the user dismisses them (rejected changes design).
// A rejected create is the one that isn't here: its document row is its record.

import type { AccessGrantRow, PushResult, RejectionReason, Uuid } from '@coauthor/shared';
import { currentUserId, timestamp, withSync } from './context';
import type { LocalDatabase } from './database';
import { removalTables, removeDocumentLocally } from './documents';
import { enqueue, type NewEntry } from './outbox';
import {
  isRejectedCreate,
  type DocumentRecord,
  type DocumentUserStateRecord,
  type OutboxEntry,
  type RejectedChange,
} from './records';

/**
 * Records the rejection, unless it needs no notice. Call it in the transaction that applies
 * the result, after the row is written: whether the document is still on this device is part
 * of the answer. A purge or leave whose document the user can no longer see must not be
 * passed: nothing brings that document back. `row` is the server's, from the result.
 */
export async function recordRejection(
  db: LocalDatabase,
  entry: OutboxEntry,
  reason: RejectionReason,
  row: PushResult['row'],
): Promise<void> {
  // Their documents are not on this device; the next pull returns them.
  const returns = entry.op === 'document.purge' || entry.op === 'grant.leave';
  const documentId = documentIdOf(entry);
  const document = await db.documents.get(documentId);
  if (document === undefined && !returns) return;
  if (!needsNotice(entry, reason, row, document)) return;

  // The cast keeps `op` paired with its payload, which TypeScript cannot follow per field.
  await db.rejectedChanges.put({
    mutationId: entry.mutationId,
    documentId,
    op: entry.op,
    payload: entry.payload,
    reason,
    changedAt: entry.createdAt,
  } as RejectedChange);
}

/** False when nothing was lost, or the user got what they wanted. */
function needsNotice(
  entry: OutboxEntry,
  reason: RejectionReason,
  row: PushResult['row'],
  document: DocumentRecord | undefined,
): boolean {
  switch (entry.op) {
    case 'document.create': // The document itself says so.
    case 'userState.touch': // The user only opened it.
      return false;
    case 'document.trash':
      if (reason === 'trashed') return false;
      break;
    // Another device may have made the same change. The server's own grant says so; the
    // reason doesn't, since the server checks the document first.
    case 'grant.set':
      return liveRole(row) !== entry.payload.role;
    case 'grant.revoke':
      return liveRole(row) !== null;
    case 'grant.transferOwnership':
      return liveRole(row) !== 'owner';
    case 'document.purge':
    case 'grant.leave':
      return true;
  }
  // The server never had the document, so its create was rejected. The local values stay,
  // and Retry sends them.
  return !(reason === 'not_found' && document?.version === 0);
}

/** The role of the grant row a `grant.*` result carries, or null when it gives no access. */
function liveRole(row: PushResult['row']): AccessGrantRow['role'] | null {
  const grant = row as AccessGrantRow | null;
  return grant === null || grant.revoked_at !== null ? null : grant.role;
}

/**
 * Deletes the rejected changes whose document is not on this device. Only a full pull that
 * skipped nothing may call it: until then a rejected purge's or leave's document may come.
 */
export async function dropOrphanedChanges(db: LocalDatabase): Promise<void> {
  const changed = (await db.rejectedChanges.orderBy('documentId').uniqueKeys()) as Uuid[];
  const documents = await db.documents.bulkGet(changed);
  const orphaned = changed.filter((_, i) => documents[i] === undefined);
  await db.rejectedChanges.where('documentId').anyOf(orphaned).delete();
}

/** The document an entry changes. Internal to the package. */
export function documentIdOf(entry: OutboxEntry): Uuid {
  if ('resourceId' in entry.payload) return entry.payload.resourceId;
  if ('documentId' in entry.payload) return entry.payload.documentId;
  return entry.payload.id;
}

/** Forgets these rejected changes: the user has seen them. IDs already gone are ignored. */
export function dismissRejectedChanges(
  db: LocalDatabase,
  mutationIds: readonly Uuid[],
): Promise<void> {
  return db.rejectedChanges.bulkDelete([...mutationIds]);
}

/**
 * Sends a rejected create again, as the document is now: its title, whether others may copy
 * it, its star, archive and last opened. Changes to it that wait unsent are dropped, since
 * the rows already include them. Returns false, doing nothing, if its create isn't rejected
 * (any more): another tab may have retried it.
 */
export function retryCreate(db: LocalDatabase, id: Uuid): Promise<boolean> {
  return db.transaction('rw', removalTables(db), async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    const document = await db.documents.get(id);
    const ownerGrant = await db.accessGrants.get(['document', id, 'user', userId]);
    if (document === undefined || ownerGrant === undefined || !isRejectedCreate(document)) {
      return false;
    }

    // An entry sent before may still be in flight, so it stays. Its result changes nothing.
    await db.outbox
      .filter(
        (entry) => entry.attempts === 0 && entry.entity !== 'grant' && documentIdOf(entry) === id,
      )
      .delete();

    // A trash is dropped with the rest, so the document is out of Trash here too.
    await db.documents.put(
      withSync({ ...document, deletedAt: null, deletedBy: null }, { syncState: 'pending' }),
    );
    // Owner even after an unsent transfer, which is rejected: the create comes after it.
    await db.accessGrants.put(withSync({ ...ownerGrant, role: 'owner' }, { syncState: 'pending' }));
    const { title, allowCopies } = document;
    await enqueue(
      db,
      {
        op: 'document.create',
        entityId: id,
        payload: { id, title, allowCopies, ownerGrantId: ownerGrant.id },
        baseVersion: null,
      },
      now,
    );

    const state = await db.documentUserState.get([userId, id]);
    if (state === undefined) return true;
    await db.documentUserState.put(withSync(state, { syncState: 'pending' }));
    for (const entry of stateEntries(state)) await enqueue(db, entry, now);
    return true;
  });
}

/** The entries that send a whole state row, with the times the user made each change. */
function stateEntries(state: DocumentUserStateRecord): NewEntry[] {
  const { documentId, starred, starredChangedAt, archived, archivedChangedAt } = state;
  const entries: NewEntry[] = [];
  const set = (payload: Extract<NewEntry, { op: 'userState.set' }>['payload']) =>
    entries.push({ op: 'userState.set', entityId: documentId, payload, baseVersion: null });

  if (starredChangedAt !== null && archivedChangedAt !== null) {
    set({ documentId, starred, starredChangedAt, archived, archivedChangedAt });
  } else if (starredChangedAt !== null) {
    set({ documentId, starred, starredChangedAt });
  } else if (archivedChangedAt !== null) {
    set({ documentId, archived, archivedChangedAt });
  }
  if (state.lastOpenedAt !== null) {
    entries.push({
      op: 'userState.touch',
      entityId: documentId,
      payload: { documentId, openedAt: state.lastOpenedAt },
      baseVersion: null,
    });
  }
  return entries;
}

/**
 * Removes a rejected create from this device for good: its content, and every change to it
 * that waits. Nothing is queued, since the server never had it. Returns false, doing
 * nothing, if its create isn't rejected (any more), so a document the server has, or is
 * being sent, is never lost.
 */
export function discardRejectedCreate(db: LocalDatabase, id: Uuid): Promise<boolean> {
  return db.transaction('rw', removalTables(db), async () => {
    const userId = await currentUserId(db);
    if (!isRejectedCreate(await db.documents.get(id))) return false;
    const waiting = await db.outbox.filter((entry) => documentIdOf(entry) === id).toArray();
    if (waiting.some((entry) => entry.op === 'document.create')) return false;
    await removeDocumentLocally(db, id, userId);
    await db.outbox.bulkDelete(waiting.map((entry) => entry.mutationId));
    return true;
  });
}
