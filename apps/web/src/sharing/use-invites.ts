import type { Invite, ProfileSearchResult, Uuid } from '@coauthor/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRouteContext } from '@tanstack/react-router';
import type { SharedRole } from './AddPeople';
import { createInvite, invitesKey, listInvites, revokeInvite, sameEmail } from './invites';
import { useOwnerList, type OwnerList, type OwnerListOptions } from './use-owner-list';

/** A document's pending invites and what the owner can do with them. */
export type Invites = Pick<OwnerList<Invite>, 'status' | 'canChange' | 'retry'> & {
  /** In the server's order (oldest first), without those whose address already has access. */
  pending: Invite[];
  /** `added` when the address turned out to have an account. Rejects with the RPC's error. */
  invite: (email: string, role: SharedRole) => Promise<'invited' | 'added'>;
  revoke: (invite: Invite) => Promise<void>;
  /** Closes the pending invite, if any, of an address that now has access. Never rejects. */
  closeFor: (email: string) => Promise<void>;
};

/**
 * The share dialog's invites (invites design, "Data"): which show, and what the owner does
 * with them.
 */
export function useInvites({
  standIns,
  ...options
}: OwnerListOptions & { standIns: ReadonlyMap<Uuid, ProfileSearchResult> }): Invites {
  const { userId, documentId, collaborators } = options;
  const { supabase, syncNow } = useRouteContext({ from: '__root__' });
  const queryClient = useQueryClient();
  const list = useOwnerList<Invite>({
    ...options,
    queryKey: invitesKey(userId, documentId),
    load: () => listInvites(supabase, documentId),
    // An accepted invite shows here as a new collaborator.
    changesWithPeople: true,
  });

  const withAccess = collaborators
    .map((entry) => entry.email ?? standIns.get(entry.principalId)?.email)
    .filter((email) => email !== undefined);
  const hasAccess = (email: string) => withAccess.some((other) => sameEmail(other, email));

  const revoke = async (invite: Invite) => {
    await revokeInvite(supabase, invite.id);
    list.drop(invite.id);
  };

  const closeFor = async (email: string) => {
    const invite = list.latest().find((other) => sameEmail(other.email, email));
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
      list.reload();
      return 'invited';
    }
    // The grant was made on the server, not here: a sync brings it to this device.
    syncNow();
    void queryClient.invalidateQueries({ queryKey: ['search_profiles', userId] });
    void closeFor(email);
    return 'added';
  };

  return {
    status: list.status,
    pending: list.items.filter((other) => !hasAccess(other.email)),
    canChange: list.canChange,
    retry: list.retry,
    invite,
    revoke,
    closeFor,
  };
}
