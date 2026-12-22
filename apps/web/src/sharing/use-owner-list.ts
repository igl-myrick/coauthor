import type { Uuid } from '@coauthor/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import { useHasSession } from '../auth/session-status';
import { useOnline } from '../net/use-online';
import type { CollaboratorEntry } from './collaborators';

/** Whose list it is, and what tells when it is out of date. */
export type OwnerListOptions = {
  userId: Uuid;
  documentId: Uuid;
  owner: boolean;
  /** Whether the server has the document; `undefined` while its row loads. */
  documentSynced: boolean | undefined;
  collaborators: CollaboratorEntry[];
};

/** A list only the document's owner can see, held by the server and read online. */
export type OwnerList<T> = {
  /** `none` while loading, when it can't be loaded now, and for anyone but the owner. */
  status: 'none' | 'error' | 'ready';
  /** In the server's order; empty unless `ready`. */
  items: T[];
  /** The owner, online with a session, so changing the list can work. */
  canChange: boolean;
  retry: () => void;
  /** Loads the list again. Nothing may wait for it: TanStack Query pauses fetches offline. */
  reload: () => void;
  /** What is loaded at the moment of the call, for work that outlives a render. */
  latest: () => T[];
  /** Takes an item the server no longer has out at once, then reloads. */
  drop: (id: string) => void;
};

/**
 * The share dialog's lists that only the owner sees: pending invites and share links (invites
 * design and share links design, "Data"). Owns when each may be asked for, when it is asked for
 * again, and what the dialog shows meanwhile.
 */
export function useOwnerList<T extends { id: string }>({
  userId,
  owner,
  documentSynced,
  collaborators,
  queryKey,
  load,
  changesWithPeople = false,
}: Omit<OwnerListOptions, 'documentId'> & {
  /** Holds the user and the document. */
  queryKey: readonly string[];
  load: () => Promise<T[]>;
  /** The list changes when someone gets or loses access. */
  changesWithPeople?: boolean;
}): OwnerList<T> {
  const queryClient = useQueryClient();
  const online = useOnline();
  const hasSession = useHasSession();
  // The user's role and the collaborators are read separately, so a transfer can reach the
  // collaborators first: then, too, the list is no longer theirs to ask for.
  const own = collaborators.find((entry) => entry.principalId === userId);
  const isOwner = owner && (own === undefined || own.role === 'owner');
  const canChange = isOwner && online && hasSession !== false;

  // The Supabase client `load` uses is one per app and never changes what a query returns, so it
  // is not part of the key.
  const result = useQuery({
    queryKey,
    queryFn: load,
    enabled: canChange,
    // An error shows at once, with Try again.
    retry: false,
  });

  // The key is a new array each render: read when needed, so that `reload` stays the same.
  const keyRef = useRef(queryKey);
  useEffect(() => {
    keyRef.current = queryKey;
  });

  // A first load still running is stopped first: invalidating would reuse it, and its answer
  // may predate the change this reload is for.
  const reload = useCallback(() => {
    const key = keyRef.current;
    void queryClient
      .cancelQueries({ queryKey: key })
      .then(() => queryClient.invalidateQueries({ queryKey: key }));
  }, [queryClient]);

  // A new document has no list until it reaches the server. First loads don't count as changes.
  const people = changesWithPeople
    ? collaborators
        .map((entry) => entry.principalId)
        .sort()
        .join()
    : '';
  const seen = useRef({ people, documentSynced });
  useEffect(() => {
    const before = seen.current;
    seen.current = { people, documentSynced };
    const peopleChanged = before.people !== '' && before.people !== people;
    const justSynced = before.documentSynced === false && documentSynced === true;
    if (peopleChanged || justSynced) reload();
  }, [people, documentSynced, reload]);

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
    items: status === 'ready' ? (result.data ?? []) : [],
    canChange,
    retry: () => {
      void result.refetch();
    },
    reload,
    latest: () => queryClient.getQueryData<T[]>(queryKey) ?? [],
    drop: (id) => {
      queryClient.setQueryData<T[]>(queryKey, (current) =>
        current?.filter((other) => other.id !== id),
      );
      reload();
    },
  };
}
