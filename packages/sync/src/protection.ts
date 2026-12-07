// Which local rows the outbox protects (sync worker design, "Protected rows"). A pulled
// value never overwrites a protected row, and a push result writes to one only through its
// own entry's result.

import type { Uuid } from '@coauthor/shared';
import { grantEntityId } from './context';
import type { LocalDatabase } from './database';
import { UserChangedError } from './errors';
import type { OutboxEntry } from './records';

export type ProtectedRows = {
  /** Documents with a protecting entry. */
  documents: Set<Uuid>;
  /** Documents whose every grant is protected (a pending purge or leave). */
  allGrantsOf: Set<Uuid>;
  /** `grantEntityId` keys of the individually protected grants. */
  grants: Set<string>;
  /** Documents whose state row for the user is protected. */
  userStates: Set<Uuid>;
};

/**
 * Reads the outbox, skipping entries whose `mutationId` is in `except`. Call it inside
 * the transaction that uses the result.
 */
export async function protectedRows(
  db: LocalDatabase,
  userId: Uuid,
  except: ReadonlySet<Uuid> = new Set(),
): Promise<ProtectedRows> {
  const result: ProtectedRows = {
    documents: new Set(),
    allGrantsOf: new Set(),
    grants: new Set(),
    userStates: new Set(),
  };

  for (const entry of await db.outbox.toArray()) {
    if (except.has(entry.mutationId)) continue;
    switch (entry.op) {
      case 'document.create':
        result.documents.add(entry.payload.id);
        result.grants.add(grantEntityId(entry.payload.id, userId));
        break;
      case 'document.update':
      case 'document.trash':
      case 'document.restore':
        result.documents.add(entry.payload.id);
        break;
      case 'document.purge':
        result.documents.add(entry.payload.id);
        result.allGrantsOf.add(entry.payload.id);
        result.userStates.add(entry.payload.id);
        break;
      case 'grant.leave':
        result.documents.add(entry.payload.resourceId);
        result.allGrantsOf.add(entry.payload.resourceId);
        result.userStates.add(entry.payload.resourceId);
        break;
      case 'grant.set':
      case 'grant.revoke':
        result.grants.add(entry.entityId);
        break;
      case 'grant.transferOwnership':
        result.grants.add(entry.entityId);
        result.grants.add(grantEntityId(entry.payload.resourceId, userId));
        break;
      case 'userState.set':
      case 'userState.touch':
        result.userStates.add(entry.payload.documentId);
        break;
      default: {
        // A new op fails to compile here until it says what it protects.
        const unhandled: never = entry;
        throw new Error(`Unknown outbox op: ${(unhandled as OutboxEntry).op}`);
      }
    }
  }
  return result;
}

export function isGrantProtected(p: ProtectedRows, resourceId: Uuid, principalId: Uuid): boolean {
  return p.allGrantsOf.has(resourceId) || p.grants.has(grantEntityId(resourceId, principalId));
}

/** Throws `UserChangedError` unless the database still belongs to `userId`. */
export async function assertUser(db: LocalDatabase, userId: Uuid): Promise<void> {
  const meta = await db.syncMeta.get('userId');
  if (meta?.key !== 'userId' || meta.value !== userId) throw new UserChangedError();
}
