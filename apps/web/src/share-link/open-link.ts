import type { Uuid } from '@coauthor/shared';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import { isAuthRefusal, reasonOf } from '../supabase-errors';

/** Why a share link didn't open its document. `dead` is for good; the others can pass. */
export type OpenFailure = 'dead' | 'trashed' | 'signed-out' | 'failed';

/**
 * Opens a share link for the session's user: they get its role, unless they already have a
 * higher one. Doing it twice gives the same answer. Never rejects, and never logs the token.
 */
export async function openShareLink(
  supabase: SupabaseClient,
  token: string,
): Promise<{ documentId: Uuid } | { failure: OpenFailure }> {
  try {
    // The client has no generated database types, so the RPC's result is typed here.
    const { data, error, status } = (await supabase.rpc('redeem_share_link', {
      p_token: token,
    })) as { data: Uuid; error: PostgrestError | null; status: number };
    if (error === null) return { documentId: data };

    const reason = reasonOf(error);
    if (reason === 'not_found' || reason === 'purged') return { failure: 'dead' };
    if (reason === 'trashed') return { failure: 'trashed' };
    if (isAuthRefusal(error, status)) return { failure: 'signed-out' };
    console.warn('Opening a share link failed', error);
  } catch (error) {
    console.warn('Opening a share link failed', error);
  }
  return { failure: 'failed' };
}
