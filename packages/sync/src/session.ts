// Which user the local database belongs to (spec §5): binding it on sign-in, and clearing
// it on sign-out or when a different user signs in. One database per origin; the signed-in
// user is `syncMeta.userId` (local database design).

import { clearAllPersistence, contentTables } from '@coauthor/editor/persistence';
import type { Uuid } from '@coauthor/shared';
import { documentsAtRisk, type Agreed } from './at-risk';
import { signedInUserId } from './context';
import type { LocalDatabase } from './database';
import { UnsyncedChangesError, UserChangedError } from './errors';

export type ClearOptions = {
  /**
   * What the user was shown and agreed to lose (sign-out design). A document at risk that isn't
   * here refuses the clear, and so does a copy set aside, or a new notice, that wasn't shown.
   * Anything else new in a document that is here doesn't.
   */
  agreed?: readonly Agreed[];
  /**
   * The open documents with edits that failed to save (`documentsAtRisk`), read inside the
   * transaction.
   */
  unsaved?: () => readonly Uuid[];
  /** `noticesWithoutCopy` from when the sign-out began. Without it, no notice refuses. */
  knownNotices?: readonly Uuid[];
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
 * Clears every table, unless something at risk isn't in `agreed`. Content goes through
 * `clearAllPersistence` (`CLAUDE.md`).
 */
async function clearAll(
  db: LocalDatabase,
  { agreed = [], unsaved = () => [], knownNotices }: ClearOptions,
): Promise<void> {
  const atRisk = await documentsAtRisk(db, {
    unsaved: unsaved(),
    ...(knownNotices && { knownNotices }),
  });
  const shown = new Map(agreed.map((document) => [document.documentId, document]));
  const wasShown = ({ documentId, setAside, refused }: Agreed) => {
    const document = shown.get(documentId);
    if (document === undefined) return false;
    return (document.setAside || !setAside) && (document.refused || !refused);
  };
  if (!atRisk.every(wasShown)) throw new UnsyncedChangesError(atRisk);
  await Promise.all(metadataTables(db).map((table) => table.clear()));
  await clearAllPersistence(db);
}

/**
 * Removes `userId`'s local data (metadata, outbox, sync cursor and every document's content) in
 * one transaction, so the device keeps nothing of theirs. Writes nothing and throws
 * `UserChangedError` if the device now belongs to someone else (another tab switched accounts),
 * or `UnsyncedChangesError` if something at risk isn't in `agreed`. With no user, another tab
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
