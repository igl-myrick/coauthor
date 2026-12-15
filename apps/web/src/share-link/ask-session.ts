import {
  isAuthRetryableFetchError,
  type Session,
  type SupabaseClient,
} from '@supabase/supabase-js';

const ASK_AGAIN_MS = 5000;

/**
 * Supabase's session; `none` when there isn't one; `unreachable` when it can't tell. After a
 * token refresh that couldn't reach it, Supabase answers with no session and that error for
 * the next minute, even once the network is back: the session is still there.
 */
export async function askSession(
  supabase: SupabaseClient,
): Promise<Session | 'none' | 'unreachable'> {
  try {
    const { data, error } = await supabase.auth.getSession();
    if (data.session !== null) return data.session;
    return isAuthRetryableFetchError(error) ? 'unreachable' : 'none';
  } catch (error) {
    console.warn('Reading the session failed', error);
    return 'unreachable';
  }
}

/** Asks until Supabase can tell, then calls `onKnown` once. Returns a function that stops it. */
export function askSessionUntilKnown(
  supabase: SupabaseClient,
  onKnown: (session: Session | 'none') => void,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ask = async () => {
    const session = await askSession(supabase);
    if (stopped) return;
    if (session === 'unreachable') timer = setTimeout(() => void ask(), ASK_AGAIN_MS);
    else onKnown(session);
  };
  void ask();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
