// The All documents list (spec §5: "All (live, not archived)"), read from Dexie.

import type { Timestamp, Uuid } from '@coauthor/shared';
import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import { useLiveQuery } from 'dexie-react-hooks';

/** One document as the list shows it. */
export type DocumentListItem = {
  id: Uuid;
  /** As stored; the list shows '' as "Untitled document". */
  title: string;
  /** 'You', the owner's display name, or 'Unknown user'. */
  ownerName: string;
  /** When the server last received a content change (`contentEditedAt`). */
  lastEdited: Timestamp | null;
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
    .filter((doc) => doc.deletedAt === null && doc.purgedAt === null)
    .toArray();
  const states = await db.documentUserState.where('userId').equals(userId).toArray();
  const archived = new Set(states.filter((s) => s.archived).map((s) => s.documentId));
  const live = documents.filter((doc) => !archived.has(doc.id));

  const grants = await db.accessGrants
    .where('[resourceType+resourceId]')
    .anyOf(live.map((doc) => ['document', doc.id]))
    .toArray();
  const ownerOf = new Map<Uuid, Uuid>();
  for (const grant of grants) {
    if (grant.role === 'owner' && grant.revokedAt === null && grant.principalType === 'user') {
      ownerOf.set(grant.resourceId, grant.principalId);
    }
  }
  const ownerIds = [...new Set(ownerOf.values())].filter((id) => id !== userId);
  const profiles = await db.profiles.bulkGet(ownerIds);
  const names = new Map<Uuid, string>();
  for (const profile of profiles) {
    if (profile !== undefined && profile.deletedAt === null) {
      names.set(profile.id, profile.displayName);
    }
  }

  const ownerName = (doc: DocumentRecord): string => {
    const owner = ownerOf.get(doc.id);
    if (owner === undefined) return 'Unknown user';
    if (owner === userId) return 'You';
    return names.get(owner) ?? 'Unknown user';
  };

  return live
    .map((doc) => ({ doc, key: Date.parse(doc.contentEditedAt ?? doc.createdAt) }))
    .sort((a, b) => b.key - a.key || (a.doc.id < b.doc.id ? 1 : a.doc.id > b.doc.id ? -1 : 0))
    .map(({ doc }) => ({
      id: doc.id,
      title: doc.title,
      ownerName: ownerName(doc),
      lastEdited: doc.contentEditedAt,
    }));
}

/** `readAllDocuments`, kept live. `undefined` while the first read runs. */
export function useAllDocuments(db: LocalDatabase, userId: Uuid): DocumentListItem[] | undefined {
  return useLiveQuery(() => readAllDocuments(db, userId), [db, userId]);
}
