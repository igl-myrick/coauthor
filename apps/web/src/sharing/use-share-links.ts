import type { ShareLink, Uuid } from '@coauthor/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouteContext } from '@tanstack/react-router';
import { useCallback, useEffect, useRef } from 'react';
import { useHasSession } from '../auth/session-status';
import { useOnline } from '../net/use-online';
import type { SharedRole } from './AddPeople';
import {
  createShareLink,
  listShareLinks,
  revokeShareLink,
  shareLinksKey,
  type LinkExpiry,
} from './share-links';

/** A document's share links and what the owner can do with them. */
export type ShareLinksState = {
  /** `none` while loading, when they can't be loaded now, and for anyone but the owner. */
  status: 'none' | 'error' | 'ready';
  /** The links that aren't revoked, in the server's order (oldest first), expired ones included. */
  links: ShareLink[];
  /** The owner, online with a session, so creating and revoking can work. */
  canChange: boolean;
  retry: () => void;
  /** Resolves to the token, which nothing else keeps. Rejects with the RPC's error. */
  create: (role: SharedRole, expiry: LinkExpiry) => Promise<string>;
  revoke: (link: ShareLink) => Promise<void>;
};

const NO_LINKS: ShareLink[] = [];

/**
 * The share dialog's share links (share links design, "Data"). As with invites, no action
 * waits for the list to reload: TanStack Query pauses fetches offline, so that wait might
 * never end.
 */
export function useShareLinks({
  userId,
  documentId,
  owner,
  documentSynced,
}: {
  userId: Uuid;
  documentId: Uuid;
  owner: boolean;
  /** Whether the server has the document; `undefined` while its row loads. */
  documentSynced: boolean | undefined;
}): ShareLinksState {
  const { supabase, syncNow } = useRouteContext({ from: '__root__' });
  const queryClient = useQueryClient();
  const online = useOnline();
  const hasSession = useHasSession();
  const canChange = owner && online && hasSession !== false;

  // The Supabase client is one per app and never changes what a query returns, so it is not
  // part of the key.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  const result = useQuery({
    queryKey: shareLinksKey(userId, documentId),
    queryFn: () => listShareLinks(supabase, documentId),
    enabled: canChange,
    // An error shows at once, with Try again.
    retry: false,
  });

  // A first load still running is stopped first: invalidating would reuse it, and its answer
  // may predate the change this reload is for.
  const reload = useCallback(() => {
    const queryKey = shareLinksKey(userId, documentId);
    void queryClient
      .cancelQueries({ queryKey })
      .then(() => queryClient.invalidateQueries({ queryKey }));
  }, [queryClient, userId, documentId]);

  // A new document has no links until it reaches the server.
  const syncedBefore = useRef(documentSynced);
  useEffect(() => {
    const justSynced = syncedBefore.current === false && documentSynced === true;
    syncedBefore.current = documentSynced;
    if (justSynced) reload();
  }, [documentSynced, reload]);

  // Not a mutation: TanStack Query would keep its result, the token, in its cache.
  const create = async (role: SharedRole, expiry: LinkExpiry) => {
    try {
      return await createShareLink(supabase, documentId, role, expiry, new Date());
    } finally {
      // After a failure too: if only the answer was lost, the link is there to revoke.
      reload();
    }
  };

  const revoke = async (link: ShareLink) => {
    await revokeShareLink(supabase, link.id);
    // The server also ended the access of those who joined: a sync brings that here.
    syncNow();
    queryClient.setQueryData<ShareLink[]>(shareLinksKey(userId, documentId), (current) =>
      current?.filter((other) => other.id !== link.id),
    );
    reload();
  };

  const status =
    !owner || (result.data === undefined && !canChange)
      ? 'none'
      : result.data !== undefined
        ? 'ready'
        : // A retry clears the error while it runs; the section keeps it until one succeeds.
          result.isError || result.errorUpdateCount > 0
          ? 'error'
          : 'none';

  return {
    status,
    links: status === 'ready' ? (result.data ?? NO_LINKS) : NO_LINKS,
    canChange,
    retry: () => {
      void result.refetch();
    },
    create,
    revoke,
  };
}
