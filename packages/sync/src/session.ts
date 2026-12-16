// Which user the local database belongs to (spec §5): binding it on sign-in, and clearing
// it on sign-out or when a different user signs in. One database per origin; the signed-in
// user is `syncMeta.userId` (local database design).

import { clearAllPersistence, contentTables } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import { signedInUserId } from './context';
import type { LocalDatabase } from './database';
import { UnsyncedChangesError } from './errors';

export type ClearOptions = {
  /**
   * Clear even though the outbox still holds changes, losing them. Only after the user has
   * confirmed it (spec §5; task 5.4). Without it, unsynced changes refuse the clear.
   */
  discardUnsynced?: boolean;
};

/**
 * The tables that hold a user's data, other than content: every table the database has,
 * so one added in a later version is cleared on sign-out without an edit here.
 */
function metadataTables(db: LocalDatabase) {
  const content = new Set(contentTables(db).map((table) => table.name));
  return db.tables.filter((table) => !content.has(table.name));
}

/** Clears every table. Content goes through `clearAllPersistence` (`CLAUDE.md`). */
async function clearAll(db: LocalDatabase, options: ClearOptions): Promise<void> {
  // A waiting open doesn't count: losing it loses only when a document was last opened, and
  // opening one offline would otherwise block signing out (lists design).
  const unsynced = await db.outbox.filter((entry) => entry.op !== 'userState.touch').count();
  if (unsynced > 0 && options.discardUnsynced !== true) {
    throw new UnsyncedChangesError(unsynced);
  }
  await Promise.all(metadataTables(db).map((table) => table.clear()));
  await clearAllPersistence(db);
}

/**
 * Removes the signed-in user's local data (metadata, outbox, sync cursor and every
 * document's content) in one transaction, so the device keeps nothing of theirs. Throws
 * `UnsyncedChangesError`, writing nothing, while changes wait in the outbox unless
 * `discardUnsynced` is set.
 */
export async function clearLocalData(db: LocalDatabase, options: ClearOptions = {}): Promise<void> {
  await db.transaction('rw', db.tables, () => clearAll(db, options));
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
 * user's data is here, clears it first, in the same transaction, under the same rule as
 * `clearLocalData`: unsynced changes refuse it unless `discardUnsynced` is set.
 */
export async function bindUser(
  db: LocalDatabase,
  userId: Uuid,
  options: ClearOptions = {},
): Promise<BindResult> {
  return db.transaction('rw', db.tables, async () => {
    const current = await signedInUserId(db);
    if (current === userId) return 'unchanged';

    let result: BindResult = 'bound';
    if (current !== undefined) {
      await clearAll(db, options);
      result = 'switched';
    }
    await db.syncMeta.put({ key: 'userId', value: userId });
    return result;
  });
}
