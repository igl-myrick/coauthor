import type { ShareLink } from '@coauthor/shared';
import { useRouteContext } from '@tanstack/react-router';
import type { SharedRole } from './AddPeople';
import {
  createShareLink,
  listShareLinks,
  revokeShareLink,
  shareLinksKey,
  type LinkExpiry,
} from './share-links';
import { useOwnerList, type OwnerList, type OwnerListOptions } from './use-owner-list';

/** A document's share links and what the owner can do with them. */
export type ShareLinksState = Pick<OwnerList<ShareLink>, 'status' | 'canChange' | 'retry'> & {
  /** The links that aren't revoked, in the server's order (oldest first), expired ones included. */
  links: ShareLink[];
  /** Resolves to the token, which nothing else keeps. Rejects with the RPC's error. */
  create: (role: SharedRole, expiry: LinkExpiry) => Promise<string>;
  revoke: (link: ShareLink) => Promise<void>;
};

/**
 * The share dialog's share links (share links design, "Data"): what the owner does with them.
 */
export function useShareLinks(options: OwnerListOptions): ShareLinksState {
  const { userId, documentId } = options;
  const { supabase, syncNow } = useRouteContext({ from: '__root__' });
  const list = useOwnerList<ShareLink>({
    ...options,
    queryKey: shareLinksKey(userId, documentId),
    load: () => listShareLinks(supabase, documentId),
  });

  // Not a mutation: TanStack Query would keep its result, the token, in its cache.
  const create = async (role: SharedRole, expiry: LinkExpiry) => {
    try {
      return await createShareLink(supabase, documentId, role, expiry, new Date());
    } finally {
      // After a failure too: if only the answer was lost, the link is there to revoke.
      list.reload();
    }
  };

  const revoke = async (link: ShareLink) => {
    await revokeShareLink(supabase, link.id);
    // The server also ended the access of those who joined: a sync brings that here.
    syncNow();
    list.drop(link.id);
  };

  return {
    status: list.status,
    links: list.items,
    canChange: list.canChange,
    retry: list.retry,
    create,
    revoke,
  };
}
