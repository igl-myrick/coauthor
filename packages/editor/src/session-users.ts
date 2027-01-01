// Whose each editing session is (overlapping edits design, §5): Yjs knows who wrote each letter
// only as the client ID of a session, so each session writes down its user's ID in the content
// doc. A hint, for showing a name: anyone who can edit can write anything here, so reading
// trusts nothing, and nothing may use it to decide permissions.

import type { Uuid } from '@coauthor/shared';
import type * as Y from 'yjs';

const SESSION_USERS_FIELD = 'sessionUsers';

/** The origin of a record's transaction; undo leaves it alone. */
const SESSION_USERS = Symbol('session users');

const CLIENT_ID = /^(0|[1-9]\d*)$/;
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Records this session as `userId`'s with its first own edit, and again if Yjs gives it a new
 * client ID. An edit that only deletes adds nothing of this session's, so it records nothing.
 * Gives the function that stops it.
 */
export function recordSessionUser(doc: Y.Doc, userId: Uuid): () => void {
  const onTransaction = (transaction: Y.Transaction) => {
    if (!transaction.local) return;
    const { clientID } = doc;
    const before = transaction.beforeState.get(clientID) ?? 0;
    if ((transaction.afterState.get(clientID) ?? 0) <= before) return;
    const users = doc.getMap(SESSION_USERS_FIELD);
    const key = String(clientID);
    if (users.has(key)) return;
    doc.transact(() => {
      users.set(key, userId);
    }, SESSION_USERS);
  };
  doc.on('afterTransaction', onTransaction);
  return () => {
    doc.off('afterTransaction', onTransaction);
  };
}

/** Whose each recorded session is, by Yjs client ID; nothing from what can't be read. */
export function readSessionUsers(doc: Y.Doc): Map<number, Uuid> {
  const users = new Map<number, Uuid>();
  doc.getMap(SESSION_USERS_FIELD).forEach((userId, key) => {
    const clientId = Number(key);
    if (!CLIENT_ID.test(key) || !Number.isSafeInteger(clientId)) return;
    if (typeof userId === 'string' && USER_ID.test(userId)) users.set(clientId, userId);
  });
  return users;
}
