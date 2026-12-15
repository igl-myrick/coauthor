import type { Invite, ProfileSearchResult, Uuid } from '@coauthor/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouteContext } from '@tanstack/react-router';
import { useCallback, useEffect, useRef } from 'react';
import { useHasSession } from '../auth/session-status';
import { useOnline } from '../net/use-online';
import type { SharedRole } from './AddPeople';
import type { CollaboratorEntry } from './collaborators';
import { createInvite, invitesKey, listInvites, revokeInvite, sameEmail } from './invites';

/** A document's pending invites and what the owner can do with them. */
export type Invites = {
  /** `none` while loading, when they can't be loaded now, and for anyone but the owner. */
  status: 'none' | 'error' | 'ready';
  /** In the server's order (oldest first), without those whose address already has access. */
  pending: Invite[];
  /** Online with a session, so inviting and revoking can work. */
  canChange: boolean;
  retry: () => void;
  /** `added` when the address turned out to have an account. Rejects with the RPC's error. */
  invite: (email: string, role: SharedRole) => Promise<'invited' | 'added'>;
  revoke: (invite: Invite) => Promise<void>;
  /** Closes the pending invite, if any, of an address that now has access. Never rejects. */
  closeFor: (email: string) => Promise<void>;
};

const NO_INVITES: Invite[] = [];

/**
 * The share dialog's invites (invites design, "Data"). No action waits for the list to
 * reload: TanStack Query pauses fetches offline, so that wait might never end.
 */
export function useInvites({
  userId,
  documentId,
  owner,
  documentSynced,
  collaborators,
  standIns,
}: {
  userId: Uuid;
  documentId: Uuid;
  owner: boolean;
  /** Whether the server has the document; `undefined` while its row loads. */
  documentSynced: boolean | undefined;
  collaborators: CollaboratorEntry[];
  standIns: ReadonlyMap<Uuid, ProfileSearchResult>;
}): Invites {
  const { supabase, syncNow } = useRouteContext({ from: '__root__' });
  const queryClient = useQueryClient();
  const online = useOnline();
  const hasSession = useHasSession();
  // The user's role and the collaborators are read separately, so a transfer can reach the
  // collaborators first: then, too, the list is no longer theirs to ask for.
  const own = collaborators.find((entry) => entry.principalId === userId);
  const isOwner = owner && (own === undefined || own.role === 'owner');
  const canChange = isOwner && online && hasSession !== false;

  // The Supabase client is one per app and never changes what a query returns, so it is not
  // part of the key.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  const result = useQuery({
    queryKey: invitesKey(userId, documentId),
    queryFn: () => listInvites(supabase, documentId),
    enabled: canChange,
    // An error shows at once, with Try again.
    retry: false,
  });

  // A first load still running is stopped first: invalidating would reuse it, and its answer
  // may predate the change this reload is for.
  const reload = useCallback(() => {
    const queryKey = invitesKey(userId, documentId);
    void queryClient
      .cancelQueries({ queryKey })
      .then(() => queryClient.invalidateQueries({ queryKey }));
  }, [queryClient, userId, documentId]);

  // An accepted invite shows here as a new collaborator: the list is out of date then. So it
  // is once a new document reaches the server. First loads don't count as changes.
  const people = collaborators
    .map((entry) => entry.principalId)
    .sort()
    .join();
  const seen = useRef({ people, documentSynced });
  useEffect(() => {
    const before = seen.current;
    seen.current = { people, documentSynced };
    const peopleChanged = before.people !== '' && before.people !== people;
    const justSynced = before.documentSynced === false && documentSynced === true;
    if (peopleChanged || justSynced) {
      reload();
    }
  }, [people, documentSynced, reload]);

  const withAccess = collaborators
    .filter((entry) => entry.syncState !== 'conflict')
    .map((entry) => entry.email ?? standIns.get(entry.principalId)?.email)
    .filter((email) => email !== undefined);
  const hasAccess = (email: string) => withAccess.some((other) => sameEmail(other, email));

  const revoke = async (invite: Invite) => {
    await revokeInvite(supabase, invite.id);
    queryClient.setQueryData<Invite[]>(invitesKey(userId, documentId), (current) =>
      current?.filter((other) => other.id !== invite.id),
    );
    reload();
  };

  const closeFor = async (email: string) => {
    const invite = queryClient
      .getQueryData<Invite[]>(invitesKey(userId, documentId))
      ?.find((other) => sameEmail(other.email, email));
    if (invite === undefined) return;
    try {
      await revoke(invite);
    } catch (error) {
      // They have access all the same, and the list hides the invite.
      console.warn('Closing the invite of someone with access failed', error);
    }
  };

  const invite = async (email: string, role: SharedRole) => {
    const answer = await createInvite(supabase, documentId, email, role);
    if (answer.kind === 'invite') {
      reload();
      return 'invited';
    }
    // The grant was made on the server, not here: a sync brings it to this device.
    syncNow();
    void queryClient.invalidateQueries({ queryKey: ['search_profiles', userId] });
    void closeFor(email);
    return 'added';
  };

  const status =
    !isOwner || (result.data === undefined && !canChange)
      ? 'none'
      : result.data !== undefined
        ? 'ready'
        : // A retry clears the error while it runs; the section stays until it succeeds.
          result.isError || result.errorUpdateCount > 0
          ? 'error'
          : 'none';

  return {
    status,
    pending:
      status === 'ready'
        ? (result.data?.filter((other) => !hasAccess(other.email)) ?? NO_INVITES)
        : NO_INVITES,
    canChange,
    retry: () => {
      void result.refetch();
    },
    invite,
    revoke,
    closeFor,
  };
}
