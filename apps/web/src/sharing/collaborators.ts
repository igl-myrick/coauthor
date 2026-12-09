// A document's collaborators as this device knows them, read from Dexie.

import type { Role, Uuid } from '@coauthor/shared';
import type { AccessGrantRecord, LocalDatabase, ProfileRecord, SyncState } from '@coauthor/sync';
import { useLiveQuery } from 'dexie-react-hooks';
import type { AvatarPerson } from '../people/Avatar';

/**
 * Whether a grant makes its principal a collaborator: live, and not rejected by the server.
 * The one rule shared by the share dialog and the document list (share dialog design).
 */
export function isCollaboratorGrant(grant: AccessGrantRecord): boolean {
  return grant.revokedAt === null && grant.syncState !== 'conflict';
}

/** Who a profile shows: `null` (Unknown user) when it is missing or a tombstone (spec §4.2). */
export function personFor(profile: ProfileRecord | undefined): AvatarPerson | null {
  if (profile === undefined || profile.deletedAt !== null) return null;
  return { id: profile.id, displayName: profile.displayName, avatarUrl: profile.avatarUrl };
}

/** Orders people by name, unknown people last, then by ID. */
export function compareByName(
  a: { id: Uuid; person: AvatarPerson | null },
  b: { id: Uuid; person: AvatarPerson | null },
): number {
  if (a.person !== null && b.person !== null) {
    const byName = a.person.displayName.localeCompare(b.person.displayName);
    if (byName !== 0) return byName;
  } else if (a.person !== b.person) {
    return a.person === null ? 1 : -1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export type CollaboratorEntry = {
  principalId: Uuid;
  role: Role;
  person: AvatarPerson | null;
  email: string | null;
  syncState: SyncState;
};

/**
 * Every unrevoked grant on a document, rejected ones included (the dialog shows them as not
 * saved): the owner first, then by name, unknown people last.
 */
export async function readDocumentCollaborators(
  db: LocalDatabase,
  documentId: Uuid,
): Promise<CollaboratorEntry[]> {
  const grants = (
    await db.accessGrants
      .where('[resourceType+resourceId]')
      .equals(['document', documentId])
      .toArray()
  ).filter((grant) => grant.revokedAt === null && grant.principalType === 'user');
  const profiles = await db.profiles.bulkGet(grants.map((grant) => grant.principalId));

  return grants
    .map((grant, i) => {
      const profile = profiles[i];
      const person = personFor(profile);
      return {
        principalId: grant.principalId,
        role: grant.role,
        person,
        email: person === null ? null : (profile?.email ?? null),
        syncState: grant.syncState,
      };
    })
    .sort((a, b) => {
      if ((a.role === 'owner') !== (b.role === 'owner')) return a.role === 'owner' ? -1 : 1;
      return compareByName({ id: a.principalId, ...a }, { id: b.principalId, ...b });
    });
}

/** `readDocumentCollaborators`, kept live. `undefined` while the first read runs. */
export function useDocumentCollaborators(
  db: LocalDatabase,
  documentId: Uuid,
): CollaboratorEntry[] | undefined {
  const result = useLiveQuery(
    async () => ({ documentId, entries: await readDocumentCollaborators(db, documentId) }),
    [db, documentId],
  );
  // `useLiveQuery` keeps its last result while a new query runs: never hand out the
  // previous document's collaborators.
  return result?.documentId === documentId ? result.entries : undefined;
}
