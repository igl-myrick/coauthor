import type { Uuid } from '@coauthor/shared';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import {
  bindUser,
  clearLocalData,
  signedInUserId,
  UnsyncedChangesError,
  UserChangedError,
  type BindResult,
  type ClearOptions,
  type LocalDatabase,
} from '@coauthor/sync';
import type { ContentManager } from '../content/content-manager';
import type { SignInProblem } from './sign-in-problem';

export type AuthSessionEvents = {
  /** The local database now belongs to `userId`: the signed-in routes can open. */
  onSignedIn: (userId: Uuid) => void;
  /**
   * A session arrived but the app could not open for it; the user must be told. When a
   * different account signed in while the previous one had documents at risk, the new sign-in
   * was undone, so nothing was lost; signing out of the previous one asks (sign-out design).
   */
  onSignInFailed: (problem: SignInProblem, cause: unknown) => void;
  /**
   * Supabase has no session: none was restored on load, or it ended (signed out, or a refresh
   * that Supabase rejected). The local database keeps its user, so editing goes on and only
   * syncing waits for the user to sign in again.
   */
  onSessionEnded: () => void;
  /**
   * Pending invites became grants (`count`, above zero). The sync that sign-in starts can
   * finish before this, so it takes another one to bring the documents to the device.
   */
  onInvitesAccepted: (count: number) => void;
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
  // Accepting is idempotent. It runs on sign-in, when the database takes a user it didn't
  // have, and once per page load for a user it already had, since invites may have
  // arrived while the app was closed. Supabase re-sending SIGNED_IN (on a tab regaining
  // focus, say) binds nothing new, so it doesn't call again.
  const invitesAccepted = new Set<Uuid>();

  const acceptInvites = async (userId: Uuid, bound: BindResult) => {
    if (bound === 'unchanged' && invitesAccepted.has(userId)) return;
    invitesAccepted.add(userId);
    const { data, error } = (await supabase.rpc('accept_pending_invites')) as {
      data: unknown;
      error: PostgrestError | null;
    };
    if (error) {
      // Offline or a server error: the next sign-in or load tries again.
      invitesAccepted.delete(userId);
      events.onError(error);
    } else if (typeof data === 'number' && data > 0) {
      events.onInvitesAccepted(data);
    }
  };

  const onSession = async (userId: Uuid) => {
    let bound: BindResult;
    try {
      bound = await bindUser(db, userId);
    } catch (error) {
      if (error instanceof UnsyncedChangesError) {
        await supabase.auth.signOut({ scope: 'local' });
        events.onSignInFailed({ kind: 'unsynced-changes', count: error.documents.length }, error);
      } else {
        events.onSignInFailed({ kind: 'failed' }, error);
      }
      return;
    }
    events.onSignedIn(userId);
    await acceptInvites(userId, bound);
  };

  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if (session === null) {
      if (event === 'SIGNED_OUT' || event === 'INITIAL_SESSION') events.onSessionEnded();
      return;
    }
    if (event !== 'SIGNED_IN' && event !== 'INITIAL_SESSION') return;
    const userId = session.user.id;
    // Supabase calls made inside this callback can deadlock its auth lock; run after it.
    setTimeout(() => {
      void onSession(userId);
    }, 0);
  });

  return () => {
    data.subscription.unsubscribe();
  };
}

/**
 * Signs this device out: clears `userId`'s local data (metadata, outbox and every document's
 * content, spec §5), then ends the Supabase session on this device. Works offline: the local
 * session is removed before the server is told. It changes nothing, and throws:
 *
 * - `UnsyncedChangesError`, while something at risk isn't in `agreed`, what the user was shown and
 *   agreed to lose;
 * - `UserChangedError`, when another tab has switched accounts: the Supabase session is then the
 *   new account's.
 *
 * Open documents stop syncing before the clear starts (`pause`), so none sends to the
 * server while the device empties. If the clear stops, the session is still there and they
 * carry on (`resume`); once it is done, every document closes (`closeAll`).
 */
export async function signOut(
  supabase: SupabaseClient,
  db: LocalDatabase,
  content: Pick<ContentManager, 'pause' | 'resume' | 'closeAll' | 'unsavedDocuments'>,
  userId: Uuid,
  options: Pick<ClearOptions, 'agreed' | 'knownNotices'> = {},
): Promise<void> {
  content.pause();
  try {
    await clearLocalData(db, userId, { ...options, unsaved: () => content.unsavedDocuments() });
  } catch (error) {
    // Nothing was cleared: carry on syncing, for whoever the device belongs to now.
    const current = error instanceof UserChangedError ? await signedInUserId(db) : userId;
    if (current !== undefined) content.resume(current);
    throw error;
  }
  content.closeAll();
  await supabase.auth.signOut({ scope: 'local' });
}
