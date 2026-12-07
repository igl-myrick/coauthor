// Pushing the outbox and applying the results (sync worker design, "Push" and "Applying a
// push result").

import {
  toCamelKeys,
  type AccessGrantRow,
  type DocumentRow,
  type DocumentUserStateRow,
  type PushEntry,
  type PushResult,
  type PushResults,
  type RejectionReason,
  type Uuid,
} from '@coauthor/shared';
import type { LocalDatabase } from './database';
import { removalTables, removeDocumentLocally } from './documents';
import { assertUser, isGrantProtected, protectedRows, type ProtectedRows } from './protection';
import type {
  AccessGrantKey,
  DocumentRecord,
  OutboxEntry,
  RestoreConflict,
  SyncFields,
} from './records';
import type { SyncTransport } from './transport';

const BATCH_SIZE = 50;

/** The server's results don't line up with the batch. Internal: nothing is applied. */
export class PushResultMismatchError extends Error {
  constructor() {
    super('The push results do not match the batch');
    this.name = 'PushResultMismatchError';
  }
}

/**
 * The first `max` entries by `createdAt`, sent or not, with `attempts` incremented in the
 * same transaction, so combining never touches an entry that may be in flight. Throws
 * `UserChangedError`, picking nothing, unless the database still belongs to `userId`.
 */
export function pickBatch(
  db: LocalDatabase,
  userId: Uuid,
  max = BATCH_SIZE,
): Promise<OutboxEntry[]> {
  return db.transaction('rw', db.outbox, db.syncMeta, async () => {
    await assertUser(db, userId);
    const batch = await db.outbox.orderBy('createdAt').limit(max).toArray();
    for (const entry of batch) {
      entry.attempts += 1;
      await db.outbox.update(entry.mutationId, { attempts: entry.attempts });
    }
    return batch;
  });
}

/**
 * Picks, pushes and applies batches until the outbox is empty. A transport error or
 * mismatched results leave the batch in the outbox with `lastError`, and are thrown.
 */
export async function pushAll(
  db: LocalDatabase,
  transport: SyncTransport,
  userId: Uuid,
): Promise<void> {
  for (;;) {
    const batch = await pickBatch(db, userId);
    if (batch.length === 0) return;

    let results: PushResults;
    try {
      results = await transport.push(batch.map(toPushEntry));
    } catch (error) {
      await recordError(db, batch, error instanceof Error ? error.message : String(error));
      throw error;
    }
    const matches =
      results.length === batch.length &&
      results.every((result, i) => result.mutation_id === batch[i]?.mutationId);
    if (!matches) {
      const error = new PushResultMismatchError();
      await recordError(db, batch, error.message);
      throw error;
    }
    await applyResults(db, userId, batch, results);
  }
}

function toPushEntry(entry: OutboxEntry): PushEntry {
  // The cast keeps `op` paired with its payload, which TypeScript cannot follow per field.
  return {
    mutation_id: entry.mutationId,
    op: entry.op,
    payload: entry.payload,
    base_version: entry.baseVersion,
  } as PushEntry;
}

function recordError(db: LocalDatabase, batch: OutboxEntry[], lastError: string): Promise<void> {
  return db.transaction('rw', db.outbox, async () => {
    for (const entry of batch) await db.outbox.update(entry.mutationId, { lastError });
  });
}

/** Applies a batch's results in order, in one transaction. */
function applyResults(
  db: LocalDatabase,
  userId: Uuid,
  batch: OutboxEntry[],
  results: PushResults,
): Promise<void> {
  return db.transaction('rw', removalTables(db), async () => {
    await assertUser(db, userId);
    for (const [i, entry] of batch.entries()) {
      // `pushAll` checked that the results line up with the batch.
      const result = results[i]!;
      await db.outbox.delete(entry.mutationId);
      // Read after the delete, so this entry and those applied before it no longer
      // protect anything: only the entries still queued do.
      const p = await protectedRows(db, userId);
      await applyResult(db, userId, p, entry, result);
    }
  });
}

async function applyResult(
  db: LocalDatabase,
  userId: Uuid,
  p: ProtectedRows,
  entry: OutboxEntry,
  result: PushResult,
): Promise<void> {
  const reason = result.status === 'rejected' ? result.reason : undefined;

  switch (entry.op) {
    // Applied, the document stays removed, whatever row comes back. Rejected with no row,
    // the user can no longer see it, so it stays removed too. Rejected with a row, it comes
    // back: the row is written as `conflict`, and the next pull restores the document.
    case 'document.purge':
    case 'grant.leave': {
      const id = entry.op === 'document.purge' ? entry.payload.id : entry.payload.resourceId;
      if (reason === undefined || result.row === null) {
        await removeDocumentLocally(db, id, userId);
      } else {
        if (entry.op === 'document.purge') {
          await writeDocument(db, p, id, result.row as DocumentRow, reason);
        } else {
          const row = result.row as AccessGrantRow;
          await writeGrant(db, p, row.resource_id, row.principal_id, row, reason);
        }
        await restoreLater(db, id, reason);
      }
      return;
    }

    case 'document.create':
    case 'document.update':
    case 'document.trash':
    case 'document.restore': {
      const id = entry.payload.id;
      const row = result.row as DocumentRow | null;
      // Gone for the user (spec §2), except a rejected create, which the server never had.
      const gone = row === null && !(entry.op === 'document.create' && reason !== undefined);
      if (!gone) await writeDocument(db, p, id, row, reason);
      // A protected document, or a rejected create kept for "Retry" and "Discard", stays.
      else if (p.documents.has(id) || isRejectedCreate(await db.documents.get(id))) {
        if (reason !== undefined) await markConflict(db, { documentId: id }, reason);
      } else await removeDocumentLocally(db, id, userId);
      if (entry.op === 'document.create') await settleOwnerGrant(db, userId, p, id, reason);
      return;
    }

    case 'grant.set':
    case 'grant.revoke':
    case 'grant.transferOwnership': {
      const row = result.row as AccessGrantRow | null;
      const [resourceId, principalId] =
        row !== null
          ? [row.resource_id, row.principal_id]
          : entry.op === 'grant.transferOwnership'
            ? [entry.payload.resourceId, entry.payload.toPrincipalId]
            : [entry.payload.resourceId, entry.payload.principalId];
      await writeGrant(db, p, resourceId, principalId, row, reason);
      // A rejected transfer leaves the user's own grant demoted locally, and its server row
      // didn't change, so only a full pull brings it back.
      if (entry.op === 'grant.transferOwnership' && reason !== undefined) {
        await db.syncMeta.put({ key: 'cursor', value: 0 });
      }
      return;
    }

    case 'userState.set':
    case 'userState.touch':
      return writeUserState(db, userId, p, entry.payload.documentId, result, reason);

    default: {
      // A new op fails to compile here until its result has a rule.
      const unhandled: never = entry;
      throw new Error(`Unknown outbox op: ${(unhandled as OutboxEntry).op}`);
    }
  }
}

/**
 * The sync fields of a row a result writes: `'conflict'` with the rejection's reason, else
 * `'synced'` unless the row is already in `'conflict'`, which it keeps with its reason.
 * Internal to the package: pulls write rows the same way.
 */
export function settled(
  local: SyncFields | undefined,
  reason: RejectionReason | undefined,
): SyncFields {
  if (reason !== undefined) return { syncState: 'conflict', conflictReason: reason };
  if (local?.syncState === 'conflict') {
    return local.conflictReason === undefined
      ? { syncState: 'conflict' }
      : { syncState: 'conflict', conflictReason: local.conflictReason };
  }
  return { syncState: 'synced' };
}

/** A document whose create the server rejected: it never had it, so it has no `changeSeq`. */
function isRejectedCreate(local: DocumentRecord | undefined): boolean {
  return local?.syncState === 'conflict' && local.changeSeq === null;
}

type RowRef =
  | { documentId: Uuid }
  | { grant: AccessGrantKey }
  | { userState: [userId: Uuid, documentId: Uuid] };

/** Marks a local row `conflict` with the reason, keeping its values. */
async function markConflict(db: LocalDatabase, ref: RowRef, reason: RejectionReason) {
  const fields: SyncFields = { syncState: 'conflict', conflictReason: reason };
  if ('documentId' in ref) await db.documents.update(ref.documentId, fields);
  else if ('grant' in ref) await db.accessGrants.update(ref.grant, fields);
  else await db.documentUserState.update(ref.userState, fields);
}

async function writeDocument(
  db: LocalDatabase,
  p: ProtectedRows,
  id: Uuid,
  row: DocumentRow | null,
  reason: RejectionReason | undefined,
): Promise<void> {
  const local = await db.documents.get(id);
  // No row (a rejected create, kept with its content) or a protected row: keep the local row.
  if (row === null || p.documents.has(id)) {
    if (reason !== undefined) await markConflict(db, { documentId: id }, reason);
    return;
  }
  // A stale row (a replayed result older than the local copy): keep the local values.
  const values = local !== undefined && row.version < local.version ? local : toCamelKeys(row);
  await db.documents.put({ ...values, ...settled(local, reason) });
}

async function writeGrant(
  db: LocalDatabase,
  p: ProtectedRows,
  resourceId: Uuid,
  principalId: Uuid,
  row: AccessGrantRow | null,
  reason: RejectionReason | undefined,
): Promise<void> {
  const key: AccessGrantKey = ['document', resourceId, 'user', principalId];
  const local = await db.accessGrants.get(key);
  if (isGrantProtected(p, resourceId, principalId)) {
    if (reason !== undefined) await markConflict(db, { grant: key }, reason);
    return;
  }
  if (row === null) {
    await db.accessGrants.delete(key);
    return;
  }
  // A stale row (a replayed result older than the local copy): keep the local values.
  // Otherwise the put is keyed by (resource, principal), so it adopts the server's `id`
  // (spec §5).
  const values = local !== undefined && row.version < local.version ? local : toCamelKeys(row);
  await db.accessGrants.put({ ...values, ...settled(local, reason) });
}

async function writeUserState(
  db: LocalDatabase,
  userId: Uuid,
  p: ProtectedRows,
  documentId: Uuid,
  result: PushResult,
  reason: RejectionReason | undefined,
): Promise<void> {
  const key: [Uuid, Uuid] = [userId, documentId];
  if (p.userStates.has(documentId)) {
    if (reason !== undefined) await markConflict(db, { userState: key }, reason);
    return;
  }
  const row = result.row as DocumentUserStateRow | null;
  if (row === null) {
    await db.documentUserState.delete(key);
    return;
  }
  const local = await db.documentUserState.get(key);
  await db.documentUserState.put({ ...toCamelKeys(row), ...settled(local, reason) });
}

/** A create's owner grant follows the document (1.4's design, "For later tasks"). */
async function settleOwnerGrant(
  db: LocalDatabase,
  userId: Uuid,
  p: ProtectedRows,
  id: Uuid,
  reason: RejectionReason | undefined,
): Promise<void> {
  const key: AccessGrantKey = ['document', id, 'user', userId];
  if (reason !== undefined) {
    await markConflict(db, { grant: key }, reason);
    return;
  }
  const local = await db.accessGrants.get(key);
  if (local === undefined || isGrantProtected(p, id, userId)) return;
  await db.accessGrants.put({ ...local, ...settled(local, undefined) });
}

/**
 * A rejected purge or leave: no ordinary pull brings the document back, since its server
 * row didn't change. So the cursor drops to 0, and the next (full) pull marks the document
 * `conflict` from `restoreConflicts`.
 */
async function restoreLater(
  db: LocalDatabase,
  documentId: Uuid,
  reason: RejectionReason,
): Promise<void> {
  const stored = await db.syncMeta.get('restoreConflicts');
  const others = stored?.key === 'restoreConflicts' ? stored.value : [];
  const value: RestoreConflict[] = [
    ...others.filter((r) => r.documentId !== documentId),
    { documentId, reason },
  ];
  await db.syncMeta.put({ key: 'restoreConflicts', value });
  await db.syncMeta.put({ key: 'cursor', value: 0 });
}
