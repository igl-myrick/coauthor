import type { Role, Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';

/**
 * This user's role on a document, from their own grant on this device; `null` without a live
 * grant. It reads the grant's `role` and never derives a role
 * from other rows (only `effective_role` computes roles). V1 has only direct user grants, so
 * that row's role is what `effective_role` returns. When V2 adds group or project grants, this
 * is the one function to replace with a role the server hands down.
 */
export async function readOwnRole(
  db: LocalDatabase,
  documentId: Uuid,
  userId: Uuid,
): Promise<Role | null> {
  const grant = await db.accessGrants.get(['document', documentId, 'user', userId]);
  return grant !== undefined && grant.revokedAt === null ? grant.role : null;
}

/** `readOwnRole`, kept live: `undefined` while loading. */
export function useOwnRole(
  db: LocalDatabase,
  documentId: Uuid,
  userId: Uuid,
): Role | null | undefined {
  // Keyed by document: never the previous document's role.
  return useKeyedLiveQuery(documentId, () => readOwnRole(db, documentId, userId), [db, userId]);
}
