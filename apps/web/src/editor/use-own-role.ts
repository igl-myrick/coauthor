import type { Role, Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { useLiveQuery } from 'dexie-react-hooks';

/**
 * This user's role on a document, from their own grant on this device: `undefined` while
 * loading, `null` without a live grant. It reads the grant's `role` and never derives a role
 * from other rows (only `effective_role` computes roles). V1 has only direct user grants, so
 * that row's role is what `effective_role` returns. When V2 adds group or project grants, this
 * is the one function to replace with a role the server hands down.
 */
export function useOwnRole(
  db: LocalDatabase,
  documentId: Uuid,
  userId: Uuid,
): Role | null | undefined {
  const result = useLiveQuery(async () => {
    const grant = await db.accessGrants.get(['document', documentId, 'user', userId]);
    return {
      documentId,
      role: grant !== undefined && grant.revokedAt === null ? grant.role : null,
    };
  }, [db, documentId, userId]);
  // `useLiveQuery` keeps its last result while a new query runs: never hand out the
  // previous document's role.
  return result?.documentId === documentId ? result.role : undefined;
}
