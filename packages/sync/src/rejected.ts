// Changes the server rejected, kept until the user dismisses them (rejected changes design).
// A rejected create is the one that isn't here: its document row is its record.

import type { AccessGrantRow, PushResult, RejectionReason, Uuid } from '@coauthor/shared';
import type { LocalDatabase } from './database';
import type { DocumentRecord, OutboxEntry, RejectedChange } from './records';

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

/** The document an entry changes. */
function documentIdOf(entry: OutboxEntry): Uuid {
  if ('resourceId' in entry.payload) return entry.payload.resourceId;
  if ('documentId' in entry.payload) return entry.payload.documentId;
  return entry.payload.id;
}
