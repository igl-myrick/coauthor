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

    for (const row of page.documents.map((r) => toCamelKeys(r))) {
      if (p.documents.has(row.id)) {
        skipped = true;
        continue;
      }
      // A document a rejected purge or leave brings back arrives as `conflict` with its reason.
      const restore = restores.find((r) => r.documentId === row.id);
      if (restore !== undefined) resolved.add(row.id);
      const local = await db.documents.get(row.id);
      await db.documents.put({ ...row, ...settled(local, restore?.reason) });
    }

    for (const row of page.grants.map((r) => toCamelKeys(r))) {
      if (isGrantProtected(p, row.resourceId, row.principalId)) {
        skipped = true;
        continue;
      }
      // Keyed by (resource, principal), so the put adopts the server's `id` (spec §5).
      const local = await db.accessGrants.get([
        row.resourceType,
        row.resourceId,
        row.principalType,
        row.principalId,
      ]);
      await db.accessGrants.put({ ...row, ...settled(local, undefined) });
    }

    for (const row of page.user_state.map((r) => toCamelKeys(r))) {
      if (p.userStates.has(row.documentId)) {
        skipped = true;
        continue;
      }
      const local = await db.documentUserState.get([row.userId, row.documentId]);
      await db.documentUserState.put({ ...row, ...settled(local, undefined) });
    }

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
    for (const row of page.profiles) await db.profiles.put(toCamelKeys(row));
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
  await db.accessGrants.each((grant) => {
    named.add(grant.principalId);
    if (grant.grantedBy !== null) named.add(grant.grantedBy);
  });
  const unnamed = (await db.profiles.toCollection().primaryKeys()).filter((id) => !named.has(id));
  await db.profiles.bulkDelete(unnamed);
}
