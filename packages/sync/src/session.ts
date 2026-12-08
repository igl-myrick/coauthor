// Which user the local database belongs to (spec §5): binding it on sign-in, and clearing
// it on sign-out or when a different user signs in. One database per origin; the signed-in
// user is `syncMeta.userId` (local database design).

import { clearAllPersistence, contentTables } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from './database';
import { UnsyncedChangesError } from './errors';

export type ClearOptions = {
  /**
   * Clear even though the outbox still holds changes, losing them. Only after the user has
   * confirmed it (spec §5; task 5.4). Without it, unsynced changes refuse the clear.
   */
  discardUnsynced?: boolean;
};

/** Every table, metadata and content; used inside the caller's transaction. */
function allTables(db: LocalDatabase) {
  return [
    db.documents,
    db.accessGrants,
    db.documentUserState,
    db.profiles,
    db.outbox,
    db.syncMeta,
    ...contentTables(db),
  ];
}

async function clearAll(db: LocalDatabase, options: ClearOptions): Promise<void> {
  const unsynced = await db.outbox.count();
  if (unsynced > 0 && options.discardUnsynced !== true) {
    throw new UnsyncedChangesError(unsynced);
  }
  await Promise.all([
    db.documents.clear(),
    db.accessGrants.clear(),
    db.documentUserState.clear(),
    db.profiles.clear(),
    db.outbox.clear(),
    db.syncMeta.clear(),
  ]);
  await clearAllPersistence(db);
}

/**
 * Removes the signed-in user's local data (metadata, outbox, sync cursor and every
 * document's content) in one transaction, so the device keeps nothing of theirs. Throws
 * `UnsyncedChangesError`, writing nothing, while changes wait in the outbox unless
 * `discardUnsynced` is set.
 */
export async function clearLocalData(db: LocalDatabase, options: ClearOptions = {}): Promise<void> {
  await db.transaction('rw', allTables(db), () => clearAll(db, options));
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
  return db.transaction('rw', allTables(db), async () => {
    const meta = await db.syncMeta.get('userId');
    const current = meta?.key === 'userId' ? meta.value : undefined;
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

/** The signed-in user on this device, or `undefined`. Reads only the local database. */
export async function signedInUserId(db: LocalDatabase): Promise<Uuid | undefined> {
  const meta = await db.syncMeta.get('userId');
  return meta?.key === 'userId' ? meta.value : undefined;
}
