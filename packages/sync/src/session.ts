// Which user the local database belongs to (spec §5): binding it on sign-in, and clearing
// it on sign-out or when a different user signs in. One database per origin; the signed-in
// user is `syncMeta.userId` (local database design).

import { clearAllPersistence, contentTables } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import { documentsAtRisk } from './at-risk';
import { signedInUserId } from './context';
import type { LocalDatabase } from './database';
import { UnsyncedChangesError, UserChangedError } from './errors';

export type ClearOptions = {
  /**
   * Documents the user was shown and agreed to lose changes to (sign-out design). Without them,
   * a document at risk refuses the clear.
   */
  discard?: readonly Uuid[];
  /**
   * The open documents with edits that failed to save (`documentsAtRisk`), read inside the
   * transaction.
   */
  unsaved?: () => readonly Uuid[];
};

/**
 * The tables that hold a user's data, other than content: every table the database has,
 * so one added in a later version is cleared on sign-out without an edit here.
 */
function metadataTables(db: LocalDatabase) {
  const content = new Set(contentTables(db).map((table) => table.name));
  return db.tables.filter((table) => !content.has(table.name));
}

/**
 * Clears every table, unless a document at risk isn't in `discard`. Content goes through
 * `clearAllPersistence` (`CLAUDE.md`).
 */
async function clearAll(
  db: LocalDatabase,
  { discard = [], unsaved = () => [] }: ClearOptions,
): Promise<void> {
  const atRisk = await documentsAtRisk(db, unsaved());
  if (atRisk.some(({ documentId }) => !discard.includes(documentId))) {
    throw new UnsyncedChangesError(atRisk);
  }
  await Promise.all(metadataTables(db).map((table) => table.clear()));
  await clearAllPersistence(db);
}

/**
 * Removes `userId`'s local data (metadata, outbox, sync cursor and every document's content) in
 * one transaction, so the device keeps nothing of theirs. Writes nothing and throws
 * `UserChangedError` if the device now belongs to someone else (another tab switched accounts),
 * or `UnsyncedChangesError` if a document at risk isn't in `discard`. With no user, another tab
 * already signed out, and it goes ahead.
 */
export async function clearLocalData(
  db: LocalDatabase,
  userId: Uuid,
  options: ClearOptions = {},
): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    const current = await signedInUserId(db);
    if (current !== undefined && current !== userId) throw new UserChangedError();
    await clearAll(db, options);
  });
}

export type BindResult =
  /** `userId` was already the signed-in user. */
  | 'unchanged'
  /** No user was signed in; now `userId` is. */
  | 'bound'
  /** Another user's data was cleared, and `userId` is now signed in. */
  | 'switched';

/**
 * Makes `userId` the database's signed-in user, after a successful sign-in. If another
 * user's data is here, clears it first, in the same transaction; throws `UnsyncedChangesError`,
 * writing nothing, while any of their documents is at risk.
 */
export async function bindUser(db: LocalDatabase, userId: Uuid): Promise<BindResult> {
  return db.transaction('rw', db.tables, async () => {
    const current = await signedInUserId(db);
    if (current === userId) return 'unchanged';

    let result: BindResult = 'bound';
    if (current !== undefined) {
      await clearAll(db, {});
      result = 'switched';
    }
    await db.syncMeta.put({ key: 'userId', value: userId });
    return result;
  });
}
