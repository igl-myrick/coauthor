// Pulling pages and applying them (sync worker design, "Pull"; spec §6.4).

import { toCamelKeys, type PullPage, type Uuid } from '@coauthor/shared';
import type { LocalDatabase } from './database';
import { removalTables, removeDocumentLocally } from './documents';
import { assertUser, isGrantProtected, protectedRows } from './protection';
import { settled } from './push';
import type { RestoreConflict } from './records';
import type { SyncTransport } from './transport';

export type AppliedPage = {
  /** A protected row (pulled or removed) was not written, so the cursor was not advanced. */
  skipped: boolean;
  /** The page's documents, less those the same page removes. */
  documentIds: Uuid[];
  /** The page's removed IDs. */
  removed: Uuid[];
};

/**
 * Applies one page in one transaction: the puts, then `removed`, then the profiles, then
 * the profile cleanup, then the cursor. The cursor is written only when `advanceCursor` is
 * true and no protected row was skipped.
 *
 * Rows are read and written in bulk, so the transaction is short however many there are. Some
 * browsers (Firefox, for one) run one write transaction at a time, whatever its tables: while
 * this one is open, an edit to an open document waits to be saved, and is lost on a reload.
 *
 * `endsFullPull`: this is the last page of a pull from cursor 0. Unless it skipped a row,
 * every document the user can see has now been returned, so a `restoreConflicts` entry
 * still unsettled is dropped: its document is gone for the user.
 */
export function applyPage(
  db: LocalDatabase,
  userId: Uuid,
  page: PullPage,
  opts: { advanceCursor: boolean; endsFullPull?: boolean },
): Promise<AppliedPage> {
  return db.transaction('rw', [...removalTables(db), db.profiles], async () => {
    await assertUser(db, userId);
    const p = await protectedRows(db, userId);
    const restores = await restoreConflicts(db);
    // Restores this page settles: marked, or removed with nothing left to mark.
    const resolved = new Set<Uuid>();
    let skipped = false;

    const documents = page.documents
      .map((r) => toCamelKeys(r))
      .filter((row) => !p.documents.has(row.id));
    if (documents.length < page.documents.length) skipped = true;
    const localDocuments = await db.documents.bulkGet(documents.map((row) => row.id));
    const settledDocuments = documents.map((row, i) => {
      // A document a rejected purge or leave brings back arrives as `conflict` with its reason.
      const restore = restores.find((r) => r.documentId === row.id);
      if (restore !== undefined) resolved.add(row.id);
      return { ...row, ...settled(localDocuments[i], restore?.reason) };
    });
    await db.documents.bulkPut(settledDocuments);

    const grants = page.grants
      .map((r) => toCamelKeys(r))
      .filter((row) => !isGrantProtected(p, row.resourceId, row.principalId));
    if (grants.length < page.grants.length) skipped = true;
    // Keyed by (resource, principal), so the put adopts the server's `id` (spec §5).
    const localGrants = await db.accessGrants.bulkGet(
      grants.map((row) => [row.resourceType, row.resourceId, row.principalType, row.principalId]),
    );
    await db.accessGrants.bulkPut(
      grants.map((row, i) => ({ ...row, ...settled(localGrants[i], undefined) })),
    );

    const states = page.user_state
      .map((r) => toCamelKeys(r))
      .filter((row) => !p.userStates.has(row.documentId));
    if (states.length < page.user_state.length) skipped = true;
    const localStates = await db.documentUserState.bulkGet(
      states.map((row) => [row.userId, row.documentId]),
    );
    await db.documentUserState.bulkPut(
      states.map((row, i) => ({ ...row, ...settled(localStates[i], undefined) })),
    );

    for (const id of page.removed) {
      if (p.documents.has(id)) {
        skipped = true;
        continue;
      }
      // A rejected create, which the server never had, stays for "Retry" and "Discard".
      const local = await db.documents.get(id);
      if (local?.syncState === 'conflict' && local.changeSeq === null) continue;
      await removeDocumentLocally(db, id, userId);
      resolved.add(id);
    }

    // Tombstones replace live profiles.
    await db.profiles.bulkPut(page.profiles.map((row) => toCamelKeys(row)));
    await cleanUpProfiles(db, userId);

    if (opts.endsFullPull === true && !skipped && restores.length > 0) {
      await db.syncMeta.put({ key: 'restoreConflicts', value: [] });
    } else if (resolved.size > 0) {
      const value = restores.filter((r) => !resolved.has(r.documentId));
      await db.syncMeta.put({ key: 'restoreConflicts', value });
    }
    if (opts.advanceCursor && !skipped) {
      await db.syncMeta.put({ key: 'cursor', value: page.cursor });
    }

    const removed = new Set(page.removed);
    return {
      skipped,
      documentIds: page.documents.map((d) => d.id).filter((id) => !removed.has(id)),
      removed: page.removed,
    };
  });
}

/**
 * Pulls and applies pages from the stored cursor until `has_more` is false (`'done'`), a
 * page skips a protected row (`'held'`), or the server asks for a reset (`'reset'`, nothing
 * written). Transport errors propagate.
 */
export async function pullAll(
  db: LocalDatabase,
  transport: SyncTransport,
  userId: Uuid,
  limit: number,
): Promise<'done' | 'held' | 'reset'> {
  const stored = await db.syncMeta.get('cursor');
  let cursor = stored?.key === 'cursor' ? stored.value : 0;
  const full = cursor === 0;
  for (;;) {
    const response = await transport.pull(cursor, limit);
    if ('reset_required' in response) return 'reset';
    const { skipped } = await applyPage(db, userId, response, {
      advanceCursor: true,
      endsFullPull: full && !response.has_more,
    });
    if (skipped) return 'held';
    if (!response.has_more) return 'done';
    cursor = response.cursor;
  }
}

async function restoreConflicts(db: LocalDatabase): Promise<RestoreConflict[]> {
  const stored = await db.syncMeta.get('restoreConflicts');
  return stored?.key === 'restoreConflicts' ? stored.value : [];
}

/**
 * Deletes every cached profile, other than the user's own, that no local grant names as
 * principal or `grantedBy`, revoked grants included (spec §6.4).
 */
async function cleanUpProfiles(db: LocalDatabase, userId: Uuid): Promise<void> {
  const named = new Set<Uuid>([userId]);
  // Not `each`: its cursor is a round trip per grant, in a transaction that must stay short.
  for (const grant of await db.accessGrants.toArray()) {
    named.add(grant.principalId);
    if (grant.grantedBy !== null) named.add(grant.grantedBy);
  }
  const unnamed = (await db.profiles.toCollection().primaryKeys()).filter((id) => !named.has(id));
  await db.profiles.bulkDelete(unnamed);
}
