// Sharing search (spec §8): online-only data, held by TanStack Query and nowhere else.

import {
  toCamelKeys,
  type ProfileSearchResult,
  type ProfileSearchRow,
  type Uuid,
} from '@coauthor/shared';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRouteContext } from '@tanstack/react-router';
import { useHasSession } from '../auth/session-status';
import { useOnline } from '../net/use-online';
import { useDebouncedValue } from './use-debounced-value';

export const SEARCH_DEBOUNCE_MS = 250;

/** People matching `query`, at most 10 (`search_profiles`). Throws the RPC's error. */
export async function searchProfiles(
  supabase: SupabaseClient,
  query: string,
): Promise<ProfileSearchResult[]> {
  // The client has no generated database types, so the RPC's result is typed here.
  const { data, error } = (await supabase.rpc('search_profiles', { p_query: query })) as {
    data: unknown;
    error: PostgrestError | null;
  };
  if (error !== null) throw error;
  return ((data ?? []) as ProfileSearchRow[]).map((row) => toCamelKeys(row));
}

/**
 * The query key. It holds the signed-in user, so one user's results (which can name their
 * co-users) are never shown to the next user on this device.
 */
export function profileSearchKey(userId: Uuid, query: string) {
  return ['search_profiles', userId, query] as const;
}

export type ProfileSearch = {
  availability: 'available' | 'offline' | 'no_session';
  status: 'idle' | 'loading' | 'success' | 'error';
  results: ProfileSearchResult[];
  /** The results are for earlier text: shown, but not to act on until the new ones arrive. */
  stale: boolean;
};

const NO_RESULTS: ProfileSearchResult[] = [];

/** Searches people as the user types, after a pause, only while online with a session. */
export function useProfileSearch(userId: Uuid, text: string): ProfileSearch {
  const { supabase } = useRouteContext({ from: '__root__' });
  const online = useOnline();
  const hasSession = useHasSession();
  const query = useDebouncedValue(text.trim(), SEARCH_DEBOUNCE_MS);
  const availability = !online ? 'offline' : hasSession === false ? 'no_session' : 'available';
  const active = availability === 'available' && text.trim() !== '' && query !== '';

  // The Supabase client is one per app and never changes what a query returns, so it is not
  // part of the key.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  const result = useQuery({
    queryKey: profileSearchKey(userId, query),
    queryFn: () => searchProfiles(supabase, query),
    enabled: active,
    staleTime: 30_000,
    // An error shows at once; typing again searches again.
    retry: false,
    // While the next search runs, the last results stay on screen, marked stale.
    placeholderData: keepPreviousData,
  });

  if (!active) return { availability, status: 'idle', results: NO_RESULTS, stale: false };
  const status = result.isError ? 'error' : result.isSuccess ? 'success' : 'loading';
  return {
    availability,
    status,
    results: status === 'success' ? (result.data ?? NO_RESULTS) : NO_RESULTS,
    stale: status === 'success' && (result.isPlaceholderData || query !== text.trim()),
  };
}
