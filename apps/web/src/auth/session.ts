import type { SupabaseClient } from '@supabase/supabase-js';
import { bindUser, clearLocalData, UnsyncedChangesError, type LocalDatabase } from '@coauthor/sync';
import type { SignInProblem } from './sign-in-problem';

export type AuthSessionEvents = {
  /** The local database now belongs to `userId`: the signed-in routes can open. */
  onSignedIn: (userId: string) => void;
  /**
   * A session arrived but the app could not open for it; the user must be told. When a
   * different account signed in while the previous one's changes were unsynced, the new
   * sign-in was undone, so nothing was lost (spec §5); the count-and-confirm is task 5.4.
   */
  onSignInFailed: (problem: SignInProblem, cause: unknown) => void;
  /** A follow-up after sign-in failed (accepting invites); the app is open regardless. */
  onError: (error: unknown) => void;
};

/**
 * Ties Supabase's session to the local database. When a session appears (a sign-in, or one
 * restored on load) its user becomes the database's signed-in user, and pending invites
 * for their email are accepted.
 *
 * A session that ends on its own (expired, refresh failed) changes nothing here: the
 * signed-in user stays, so local editing goes on and only syncing pauses (`CLAUDE.md`).
 * Only `signOut` clears the device.
 */
export function startAuthSession(
  supabase: SupabaseClient,
  db: LocalDatabase,
  events: AuthSessionEvents,
): () => void {
  // Accepting is idempotent; once per user per page load is enough, plus each new sign-in.
  const invitesAccepted = new Set<string>();

  const acceptInvites = async (userId: string, force: boolean) => {
    if (!force && invitesAccepted.has(userId)) return;
    invitesAccepted.add(userId);
    const { error } = await supabase.rpc('accept_pending_invites');
    if (error) {
      // Offline or a server error: the next sign-in or load tries again.
      invitesAccepted.delete(userId);
      events.onError(error);
    }
  };

  const onSession = async (userId: string, isNewSignIn: boolean) => {
    try {
      await bindUser(db, userId);
    } catch (error) {
      if (error instanceof UnsyncedChangesError) {
        await supabase.auth.signOut({ scope: 'local' });
        events.onSignInFailed({ kind: 'unsynced-changes', count: error.count }, error);
      } else {
        events.onSignInFailed({ kind: 'failed' }, error);
      }
      return;
    }
    events.onSignedIn(userId);
    await acceptInvites(userId, isNewSignIn);
  };

  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if (session === null) return;
    if (event !== 'SIGNED_IN' && event !== 'INITIAL_SESSION') return;
    const userId = session.user.id;
    // Supabase calls made inside this callback can deadlock its auth lock; run after it.
    setTimeout(() => {
      void onSession(userId, event === 'SIGNED_IN');
    }, 0);
  });

  return () => {
    data.subscription.unsubscribe();
  };
}

/**
 * Signs this device out: clears the user's local data (metadata, outbox and every
 * document's content, spec §5), then ends the Supabase session on this device. Throws
 * `UnsyncedChangesError` and changes nothing while changes are unsynced; asking the user
 * to discard them is task 5.4. Works offline: the local session is removed before the
 * server is told.
 */
export async function signOut(supabase: SupabaseClient, db: LocalDatabase): Promise<void> {
  await clearLocalData(db);
  await supabase.auth.signOut({ scope: 'local' });
}
