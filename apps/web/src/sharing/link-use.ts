// Who has joined a document through each share link, as this device knows it, from Dexie.

import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';
import { isCollaboratorGrant } from './collaborators';

export type LinkUse = {
  /**
   * How many people's access comes from each link: the ones revoking it would end. Someone who
   * had access already, or whose role the owner has since changed, has a direct grant.
   */
  joined: ReadonlyMap<Uuid, number>;
  /**
   * Whether a change to this document's grants hasn't reached the server. Until a role change
   * has, the server still counts that person's access as the link's.
   */
  grantsPending: boolean;
};

export async function readLinkUse(db: LocalDatabase, documentId: Uuid): Promise<LinkUse> {
  const grants = await db.accessGrants
    .where('[resourceType+resourceId]')
    .equals(['document', documentId])
    .toArray();
  const joined = new Map<Uuid, number>();
  for (const grant of grants) {
    if (grant.sourceLinkId === null || !isCollaboratorGrant(grant)) continue;
    joined.set(grant.sourceLinkId, (joined.get(grant.sourceLinkId) ?? 0) + 1);
  }
  return { joined, grantsPending: grants.some((grant) => grant.syncState === 'pending') };
}

/** `readLinkUse`, kept live. `undefined` while the first read runs. */
export function useLinkUse(db: LocalDatabase, documentId: Uuid): LinkUse | undefined {
  return useKeyedLiveQuery(documentId, () => readLinkUse(db, documentId), [db]);
}
