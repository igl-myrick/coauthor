// The All documents list (spec §5: "All (live, not archived)"), read from Dexie.

import type { Timestamp, Uuid } from '@coauthor/shared';
import type { AccessGrantRecord, DocumentRecord, LocalDatabase } from '@coauthor/sync';
import { useLiveQuery } from 'dexie-react-hooks';
import type { AvatarPerson } from '../people/Avatar';
import { compareByName, isCollaboratorGrant, personFor } from '../sharing/collaborators';

/** One collaborator in the list's avatar stack; `person` is `null` for Unknown user. */
export type ListCollaborator = { id: Uuid; person: AvatarPerson | null };

/** One document as the list shows it. */
export type DocumentListItem = {
  id: Uuid;
  /** As stored; the list shows '' as "Untitled document". */
  title: string;
  /** 'You', the owner's display name, or 'Unknown user'. */
  ownerName: string;
  /** When the server last received a content change (`contentEditedAt`). */
  lastEdited: Timestamp | null;
  /** Whether the signed-in user's own live grant is the owner's. */
  isOwner: boolean;
  /** Its collaborators other than the owner, by name, unknown people last. */
  collaborators: ListCollaborator[];
};

/**
 * The user's live, unarchived documents, newest first by last edited. A document never
 * edited on the server sorts by when it was created, so a new one comes first.
 */
export async function readAllDocuments(
  db: LocalDatabase,
  userId: Uuid,
): Promise<DocumentListItem[]> {
  // `null` can't be indexed, so live documents are found in memory.
  const documents = await db.documents
    .filter((document) => document.deletedAt === null && document.purgedAt === null)
    .toArray();
  const states = await db.documentUserState.where('userId').equals(userId).toArray();
  const archived = new Set(states.filter((s) => s.archived).map((s) => s.documentId));
  const live = documents.filter((document) => !archived.has(document.id));

  const grants = await db.accessGrants
    .where('[resourceType+resourceId]')
    .anyOf(live.map((document) => ['document', document.id]))
    .toArray();
  const ownerOf = new Map<Uuid, Uuid>();
  const othersOf = new Map<Uuid, AccessGrantRecord[]>();
  for (const grant of grants) {
    if (grant.principalType !== 'user' || grant.revokedAt !== null) continue;
    if (grant.role === 'owner') {
      // The owner keeps their name even while their grant is rejected (a rejected create).
      ownerOf.set(grant.resourceId, grant.principalId);
    } else if (isCollaboratorGrant(grant)) {
      othersOf.set(grant.resourceId, [...(othersOf.get(grant.resourceId) ?? []), grant]);
    }
  }
  const named = new Set<Uuid>([...ownerOf.values()]);
  for (const list of othersOf.values()) for (const grant of list) named.add(grant.principalId);
  named.delete(userId);
  const profiles = await db.profiles.bulkGet([...named]);
  const people = new Map<Uuid, AvatarPerson>();
  for (const profile of profiles) {
    const person = personFor(profile);
    if (person !== null) people.set(person.id, person);
  }

  const ownerName = (document: DocumentRecord): string => {
    const owner = ownerOf.get(document.id);
    if (owner === undefined) return 'Unknown user';
    if (owner === userId) return 'You';
    return people.get(owner)?.displayName ?? 'Unknown user';
  };

  const collaborators = (document: DocumentRecord): ListCollaborator[] =>
    (othersOf.get(document.id) ?? [])
      .map((grant) => ({ id: grant.principalId, person: people.get(grant.principalId) ?? null }))
      .sort(compareByName);

  return live
    .map((document) => ({
      document,
      key: Date.parse(document.contentEditedAt ?? document.createdAt),
    }))
    .sort(
      (a, b) =>
        b.key - a.key ||
        (a.document.id < b.document.id ? 1 : a.document.id > b.document.id ? -1 : 0),
    )
    .map(({ document }) => ({
      id: document.id,
      title: document.title,
      ownerName: ownerName(document),
      lastEdited: document.contentEditedAt,
      isOwner: ownerOf.get(document.id) === userId,
      collaborators: collaborators(document),
    }));
}

/** `readAllDocuments`, kept live. `undefined` while the first read runs. */
export function useAllDocuments(db: LocalDatabase, userId: Uuid): DocumentListItem[] | undefined {
  return useLiveQuery(() => readAllDocuments(db, userId), [db, userId]);
}
