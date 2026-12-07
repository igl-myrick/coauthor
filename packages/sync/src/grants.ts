// Repository functions for access grants (spec §6.2). No role checks: the server decides
// what the user may do, and the UI hides what their role doesn't permit.

import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import { currentUserId, grantEntityId, pending, timestamp } from './context';
import type { LocalDatabase } from './database';
import { loadDocument, removalTables, removeDocumentLocally } from './documents';
import { DocumentNotFoundError } from './errors';
import { enqueue } from './outbox';
import type { AccessGrantRecord } from './records';

const grantTables = (db: LocalDatabase) => [db.documents, db.accessGrants, db.outbox, db.syncMeta];

/** The grant, read inside the caller's transaction; throws if it is not on this device. */
async function loadGrant(
  db: LocalDatabase,
  id: Uuid,
  principalId: Uuid,
): Promise<AccessGrantRecord> {
  const grant = await db.accessGrants.get(['document', id, 'user', principalId]);
  if (grant === undefined) throw new DocumentNotFoundError(id);
  return grant;
}

/**
 * Shares a document with a user, or changes their role. An existing grant, live or
 * revoked, is reused with its `id`, as `_m_grant_set` does: it becomes a direct grant from
 * the user, with `revokedAt` and `sourceLinkId` cleared.
 */
export function shareDocument(
  db: LocalDatabase,
  id: Uuid,
  principalId: Uuid,
  role: Exclude<Role, 'owner'>,
): Promise<void> {
  return db.transaction('rw', grantTables(db), async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    await loadDocument(db, id);
    const existing = await db.accessGrants.get(['document', id, 'user', principalId]);
    const grantId = existing?.id ?? uuidv7();

    await db.accessGrants.put({
      ...(existing ?? {
        id: grantId,
        resourceType: 'document',
        resourceId: id,
        principalType: 'user',
        principalId,
        createdAt: now,
        version: 0,
        changeSeq: null,
      }),
      role,
      revokedAt: null,
      sourceLinkId: null,
      grantedBy: userId,
      updatedAt: now,
      ...pending(existing),
    });
    await enqueue(
      db,
      {
        op: 'grant.set',
        entityId: grantEntityId(id, principalId),
        payload: { id: grantId, resourceId: id, principalId, role },
        baseVersion: existing?.version ?? null,
      },
      now,
    );
  });
}

/** Revokes a user's access. The row stays: revoked grants still name profiles (spec §6.4). */
export function revokeAccess(db: LocalDatabase, id: Uuid, principalId: Uuid): Promise<void> {
  return db.transaction('rw', grantTables(db), async () => {
    await currentUserId(db);
    const now = timestamp();
    await loadDocument(db, id);
    const grant = await loadGrant(db, id, principalId);

    await db.accessGrants.put({ ...grant, revokedAt: now, updatedAt: now, ...pending(grant) });
    await enqueue(
      db,
      {
        op: 'grant.revoke',
        entityId: grantEntityId(id, principalId),
        payload: { resourceId: id, principalId },
        baseVersion: grant.version,
      },
      now,
    );
  });
}

/**
 * Transfers ownership: the user's grant becomes `editor` and the target's `owner`, as
 * `_m_grant_transfer_ownership` does. The entry names the new owner's grant, which is the
 * row the server returns.
 */
export function transferOwnership(db: LocalDatabase, id: Uuid, toPrincipalId: Uuid): Promise<void> {
  return db.transaction('rw', grantTables(db), async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    await loadDocument(db, id);
    const own = await loadGrant(db, id, userId);
    const target = await loadGrant(db, id, toPrincipalId);

    await db.accessGrants.put({ ...own, role: 'editor', updatedAt: now, ...pending(own) });
    await db.accessGrants.put({
      ...target,
      role: 'owner',
      sourceLinkId: null,
      updatedAt: now,
      ...pending(target),
    });
    await enqueue(
      db,
      {
        op: 'grant.transferOwnership',
        entityId: grantEntityId(id, toPrincipalId),
        payload: { resourceId: id, toPrincipalId },
        baseVersion: target.version,
      },
      now,
    );
  });
}

/** Leaves a document shared with the user, and clears it from this device at once. */
export function leaveDocument(db: LocalDatabase, id: Uuid): Promise<void> {
  return db.transaction('rw', removalTables(db), async () => {
    const userId = await currentUserId(db);
    const now = timestamp();
    await loadDocument(db, id);
    const ownGrant = await db.accessGrants.get(['document', id, 'user', userId]);
    await removeDocumentLocally(db, id, userId);
    await enqueue(
      db,
      {
        op: 'grant.leave',
        entityId: grantEntityId(id, userId),
        payload: { resourceId: id },
        baseVersion: ownGrant?.version ?? null,
      },
      now,
    );
  });
}
