// The document lists (spec §5, lists design), read from Dexie.

import type { Role, Timestamp, Uuid } from '@coauthor/shared';
import type { AccessGrantRecord, DocumentRecord, LocalDatabase } from '@coauthor/sync';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';
import type { AvatarPerson } from '../people/Avatar';
import { notSavedOf, type NotSaved } from '../rejected/use-rejected-changes';
import { compareByName, isCollaboratorGrant, personFor } from '../sharing/collaborators';
import { displayTitle } from './display-title';
import { DOCUMENT_LISTS, type ListCandidate, type ListName } from './document-lists';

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
  /** The user's own marks on it. */
  starred: boolean;
  archived: boolean;
  /** When the user last opened it. */
  lastOpened: Timestamp | null;
  /** When it was moved to Trash; null for a live document. */
  trashedAt: Timestamp | null;
  /** What its "Not saved" badge is for. */
  notSaved: NotSaved;
};

export type DocumentListResult = {
  items: DocumentListItem[];
  /** Whether the user has any live archived document (All documents' empty state). */
  hasArchived: boolean;
};

/**
 * The documents a list holds, in its order, with what their rows show.
 *
 * Tables are read whole and filtered here: Dexie's `filter` and `bulkGet` make a request for every
 * row, and WebKit can take about 15 ms for each.
 */
export async function readDocumentList(
  db: LocalDatabase,
  userId: Uuid,
  list: ListName,
): Promise<DocumentListResult> {
  const { holds, sortKey } = DOCUMENT_LISTS[list];
  const candidates = await readCandidates(db, userId);
  const inTrash = list === 'trash';
  const held = candidates
    .filter(({ document }) => (document.deletedAt !== null) === inTrash)
    .filter(holds)
    .map((candidate) => ({ candidate, key: sortKey(candidate) }))
    .sort((a, b) => b.key - a.key || compareIds(b.candidate.document.id, a.candidate.document.id))
    .map(({ candidate }) => candidate);

  const changed = new Set((await db.rejectedChanges.toArray()).map((change) => change.documentId));
  // Only the IDs: a record can hold a whole document's content.
  for (const id of await db.refusedEdits.orderBy('documentId').uniqueKeys()) {
    changed.add(id as Uuid);
  }
  const heldIds = new Set(held.map(({ document }) => document.id));
  const grants = (await db.accessGrants.toArray()).filter(
    (grant) => grant.resourceType === 'document' && heldIds.has(grant.resourceId),
  );
  const ownerOf = new Map<Uuid, Uuid>();
  const othersOf = new Map<Uuid, AccessGrantRecord[]>();
  for (const grant of grants) {
    if (grant.principalType !== 'user' || grant.revokedAt !== null) continue;
    if (grant.role === 'owner') {
      ownerOf.set(grant.resourceId, grant.principalId);
    } else if (isCollaboratorGrant(grant)) {
      othersOf.set(grant.resourceId, [...(othersOf.get(grant.resourceId) ?? []), grant]);
    }
  }
  const named = new Set<Uuid>([...ownerOf.values()]);
  for (const list of othersOf.values()) for (const grant of list) named.add(grant.principalId);
  named.delete(userId);
  const profiles = (await db.profiles.toArray()).filter((profile) => named.has(profile.id));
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

  return {
    items: held.map(({ document, starred, archived, lastOpened }) => ({
      id: document.id,
      title: document.title,
      ownerName: ownerName(document),
      lastEdited: document.contentEditedAt,
      isOwner: ownerOf.get(document.id) === userId,
      collaborators: collaborators(document),
      starred,
      archived,
      lastOpened,
      trashedAt: document.deletedAt,
      notSaved: notSavedOf(document, changed.has(document.id)),
    })),
    hasArchived: candidates.some(
      ({ document, archived }) => archived && document.deletedAt === null,
    ),
  };
}

/** Every document on the device that isn't purged, with the user's own marks and role. */
async function readCandidates(db: LocalDatabase, userId: Uuid): Promise<ListCandidate[]> {
  // `null` can't be indexed, so these are found in memory.
  const documents = (await db.documents.toArray()).filter((document) => document.purgedAt === null);
  const states = await db.documentUserState.where('userId').equals(userId).toArray();
  const stateOf = new Map(states.map((state) => [state.documentId, state]));
  const grants = await db.accessGrants.where('principalId').equals(userId).toArray();
  const roleOf = new Map<Uuid, Role>();
  for (const grant of grants) {
    if (grant.principalType === 'user' && grant.revokedAt === null) {
      roleOf.set(grant.resourceId, grant.role);
    }
  }
  return documents.map((document) => {
    const state = stateOf.get(document.id);
    return {
      document,
      starred: state?.starred ?? false,
      archived: state?.archived ?? false,
      lastOpened: state?.lastOpenedAt ?? null,
      ownRole: roleOf.get(document.id) ?? null,
    };
  });
}

const compareIds = (a: Uuid, b: Uuid): number => (a < b ? -1 : a > b ? 1 : 0);

/** `readDocumentList`, kept live. `undefined` while the list's first read runs. */
export function useDocumentList(
  db: LocalDatabase,
  userId: Uuid,
  list: ListName,
): DocumentListResult | undefined {
  return useKeyedLiveQuery(list, () => readDocumentList(db, userId, list), [db, userId]);
}

/** The items a search shows: those whose title, as the list shows it, holds the query. */
export function matchDocuments(items: DocumentListItem[], query: string): DocumentListItem[] {
  const needle = query.trim().toLocaleLowerCase();
  return items.filter((item) => displayTitle(item.title).toLocaleLowerCase().includes(needle));
}
