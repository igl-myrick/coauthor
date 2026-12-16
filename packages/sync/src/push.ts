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
import { withSync } from './context';
import type { LocalDatabase } from './database';
import { removalTables, removeDocumentLocally } from './documents';
import { assertUser, isGrantProtected, protectedRows, type ProtectedRows } from './protection';
import { isRejectedCreate, type AccessGrantKey, type OutboxEntry } from './records';
import { recordRejection } from './rejected';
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

/**
 * Applies a batch's results in order, in one transaction. Applied or rejected, a row takes
 * the server's value; a rejected change is recorded (`rejected.ts`).
 */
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
    // back: no ordinary pull returns it, since its server row didn't change, so the next one
    // starts from cursor 0.
    case 'document.purge':
    case 'grant.leave': {
      const id = entry.op === 'document.purge' ? entry.payload.id : entry.payload.resourceId;
      if (reason === undefined || result.row === null) {
        await removeDocumentLocally(db, id, userId);
        return;
      }
      if (entry.op === 'document.purge') {
        await writeDocument(db, p, id, result.row as DocumentRow);
      } else {
        const row = result.row as AccessGrantRow;
        await writeGrant(db, p, row.resource_id, row.principal_id, row);
      }
      await db.syncMeta.put({ key: 'cursor', value: 0 });
      break;
    }

    case 'document.create': {
      const id = entry.payload.id;
      const row = result.row as DocumentRow | null;
      if (reason !== undefined && row === null) {
        await keepRejectedCreate(db, userId, id, reason);
        return;
      }
      // With a row, the server has the document, whatever it said about the create.
      if (row !== null) await writeDocument(db, p, id, row);
      else if (!p.documents.has(id)) await removeDocumentLocally(db, id, userId);
      await settleOwnerGrant(db, userId, p, id);
      return;
    }

    case 'document.update':
    case 'document.trash':
    case 'document.restore': {
      const id = entry.payload.id;
      const row = result.row as DocumentRow | null;
      if (row !== null) await writeDocument(db, p, id, row);
      // With no row it is gone for the user (spec §2). A protected document stays, and so
      // does a rejected create, which the server never had.
      else if (!p.documents.has(id) && !isRejectedCreate(await db.documents.get(id))) {
        await removeDocumentLocally(db, id, userId);
      }
      break;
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
      await writeGrant(db, p, resourceId, principalId, row);
      // A rejected transfer leaves the user's own grant demoted locally, and its server row
      // didn't change, so only a full pull brings it back. The server has no grant on a
      // rejected create.
      if (entry.op === 'grant.transferOwnership' && reason !== undefined) {
        await db.syncMeta.put({ key: 'cursor', value: 0 });
        if (isRejectedCreate(await db.documents.get(resourceId))) {
          await restoreOwnerGrant(db, userId, resourceId);
        }
      }
      break;
    }

    case 'userState.set':
    case 'userState.touch':
      await writeUserState(
        db,
        userId,
        p,
        entry.payload.documentId,
        result.row as DocumentUserStateRow | null,
      );
      break;

    default: {
      // A new op fails to compile here until its result has a rule.
      const unhandled: never = entry;
      throw new Error(`Unknown outbox op: ${(unhandled as OutboxEntry).op}`);
    }
  }

  if (reason !== undefined) await recordRejection(db, entry, reason, result.row);
}

/** Writes a document's server row, unless a newer change protects the local one. */
async function writeDocument(
  db: LocalDatabase,
  p: ProtectedRows,
  id: Uuid,
  row: DocumentRow,
): Promise<void> {
  if (p.documents.has(id)) return;
  const local = await db.documents.get(id);
  // A stale row (a replayed result older than the local copy): keep the local values.
  await db.documents.put(
    local !== undefined && row.version < local.version
      ? withSync(local, { syncState: 'synced' })
      : { ...toCamelKeys(row), syncState: 'synced' },
  );
}

/** The same for a grant. With no row, the server has none, so the local one goes. */
async function writeGrant(
  db: LocalDatabase,
  p: ProtectedRows,
  resourceId: Uuid,
  principalId: Uuid,
  row: AccessGrantRow | null,
): Promise<void> {
  if (isGrantProtected(p, resourceId, principalId)) return;
  const key: AccessGrantKey = ['document', resourceId, 'user', principalId];
  if (row === null) {
    await db.accessGrants.delete(key);
    return;
  }
  const local = await db.accessGrants.get(key);
  // A stale row: keep the local values. Otherwise the put is keyed by (resource,
  // principal), so it adopts the server's `id` (spec §5).
  await db.accessGrants.put(
    local !== undefined && row.version < local.version
      ? withSync(local, { syncState: 'synced' })
      : { ...toCamelKeys(row), syncState: 'synced' },
  );
}

/** The same for the user's state row. A rejected create keeps its own, for Retry to send. */
async function writeUserState(
  db: LocalDatabase,
  userId: Uuid,
  p: ProtectedRows,
  documentId: Uuid,
  row: DocumentUserStateRow | null,
): Promise<void> {
  if (p.userStates.has(documentId)) return;
  if (row !== null) {
    await db.documentUserState.put({ ...toCamelKeys(row), syncState: 'synced' });
  } else if (!isRejectedCreate(await db.documents.get(documentId))) {
    await db.documentUserState.delete([userId, documentId]);
  }
}

/** An applied create's owner grant follows the document (1.4's design, "For later tasks"). */
async function settleOwnerGrant(
  db: LocalDatabase,
  userId: Uuid,
  p: ProtectedRows,
  id: Uuid,
): Promise<void> {
  const local = await db.accessGrants.get(['document', id, 'user', userId]);
  if (local === undefined || isGrantProtected(p, id, userId)) return;
  await db.accessGrants.put(withSync(local, { syncState: 'synced' }));
}

/**
 * A rejected create stays on this device with its content, for Retry and Discard, whatever
 * newer changes wait. Out of Trash, so the lists show it. Does nothing if it is gone.
 */
async function keepRejectedCreate(
  db: LocalDatabase,
  userId: Uuid,
  id: Uuid,
  reason: RejectionReason,
): Promise<void> {
  await db.documents.update(id, {
    syncState: 'conflict',
    conflictReason: reason,
    deletedAt: null,
    deletedBy: null,
  });
  await restoreOwnerGrant(db, userId, id);
}

/** Makes the user the owner of their rejected create. The server doesn't have the grant. */
async function restoreOwnerGrant(db: LocalDatabase, userId: Uuid, id: Uuid): Promise<void> {
  await db.accessGrants.update(['document', id, 'user', userId], {
    role: 'owner',
    syncState: 'pending',
  });
}
