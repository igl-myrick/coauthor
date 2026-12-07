// Repository functions for the user's own state of a document: starred, archived and last
// opened (spec §6.2). State rows have no `version`, so their entries send `baseVersion: null`.

import type { MutationPayloads, Timestamp, Uuid } from '@coauthor/shared';
import { currentUserId, pending, timestamp } from './context';
import type { LocalDatabase } from './database';
import { loadDocument } from './documents';
import { enqueue } from './outbox';
import type { DocumentUserStateRecord } from './records';

type StateChange = Partial<
  Pick<
    DocumentUserStateRecord,
    'starred' | 'starredChangedAt' | 'archived' | 'archivedChangedAt' | 'lastOpenedAt'
  >
>;

/** Stars or unstars a document for the user. */
export function setStarred(db: LocalDatabase, id: Uuid, starred: boolean): Promise<void> {
  return setState(db, id, (now) => ({
    change: { starred, starredChangedAt: now },
    payload: { documentId: id, starred, starredChangedAt: now },
  }));
}

/** Archives or unarchives a document for the user. */
export function setArchived(db: LocalDatabase, id: Uuid, archived: boolean): Promise<void> {
  return setState(db, id, (now) => ({
    change: { archived, archivedChangedAt: now },
    payload: { documentId: id, archived, archivedChangedAt: now },
  }));
}

/**
 * Records that the user opened a document, for Recent. Keeps a later stored time, compared
 * as instants: pulled times have microseconds and an offset, local ones milliseconds and
 * `Z`. Does nothing for a trashed document, which doesn't update Recent (spec §2).
 */
export function recordOpened(db: LocalDatabase, id: Uuid): Promise<void> {
  return db.transaction('rw', stateTables(db), async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    const doc = await loadDocument(db, id);
    if (doc.deletedAt !== null) return;

    const state = await db.documentUserState.get([userId, id]);
    const stored = state?.lastOpenedAt ?? null;
    const lastOpenedAt = stored !== null && Date.parse(stored) >= Date.parse(now) ? stored : now;
    await writeState(db, userId, id, state, { lastOpenedAt });
    await enqueue(
      db,
      {
        op: 'userState.touch',
        entityId: id,
        payload: { documentId: id, openedAt: now },
        baseVersion: null,
      },
      now,
    );
  });
}

const stateTables = (db: LocalDatabase) => [
  db.documents,
  db.documentUserState,
  db.outbox,
  db.syncMeta,
];

function setState(
  db: LocalDatabase,
  id: Uuid,
  make: (now: Timestamp) => { change: StateChange; payload: MutationPayloads['userState.set'] },
): Promise<void> {
  return db.transaction('rw', stateTables(db), async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    await loadDocument(db, id);
    const { change, payload } = make(now);
    const state = await db.documentUserState.get([userId, id]);
    await writeState(db, userId, id, state, change);
    await enqueue(db, { op: 'userState.set', entityId: id, payload, baseVersion: null }, now);
  });
}

/** Upserts the user's state row with the change, pending. */
async function writeState(
  db: LocalDatabase,
  userId: Uuid,
  documentId: Uuid,
  state: DocumentUserStateRecord | undefined,
  change: StateChange,
): Promise<void> {
  await db.documentUserState.put({
    ...(state ?? {
      userId,
      documentId,
      starred: false,
      starredChangedAt: null,
      archived: false,
      archivedChangedAt: null,
      lastOpenedAt: null,
      changeSeq: null,
    }),
    ...change,
    ...pending(state),
  });
}
