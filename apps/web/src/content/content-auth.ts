// Ties the content manager to Supabase's session (editor live design, "Session"), keeping
// one rule: a document opened for the device's user is only ever authenticated with that
// user's token. Supabase's session can belong to someone else for a while: another tab
// signed in as B before this tab has bound B, or a refresh that lands before the sign-in
// that would bind its user (or one that is refused for unsynced changes).

import type { Uuid } from '@coauthor/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ContentManager } from './content-manager';

export type ContentAuth<Manager> = {
  /** The manager, built with the guarded token source. */
  readonly content: Manager;
  /** The device now belongs to `userId` (`onSignedIn`): their documents connect. */
  onSignedIn(userId: Uuid): void;
  /** Supabase has no session (`onSessionEnded`): connections stop, editing goes on. */
  onSessionEnded(): void;
  /** Stops listening for refreshed tokens. */
  stop(): void;
};

/**
 * Builds the manager with a token source that answers only for the device's user, and
 * resumes it on a refreshed token for that user. `main.tsx` passes `onSignedIn` and
 * `onSessionEnded` on from `startAuthSession`.
 */
export function wireContentAuth<Manager extends Pick<ContentManager, 'pause' | 'resume'>>(
  supabase: SupabaseClient,
  createManager: (getToken: () => Promise<string | null>) => Manager,
): ContentAuth<Manager> {
  /** The device's user, as last bound; `null` until the first sign-in this load. */
  let boundUser: Uuid | null = null;

  const content = createManager(async () => {
    const { data } = await supabase.auth.getSession();
    const session = data.session;
    // Another user's session (or none): no token, so the manager pauses that connection
    // until a sign-in or refresh for the device's user resumes it.
    if (session === null || boundUser === null || session.user.id !== boundUser) return null;
    return session.access_token;
  });

  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if (event !== 'TOKEN_REFRESHED' || session === null) return;
    const refreshedFor = session.user.id;
    // Supabase calls made inside this callback can deadlock its auth lock, and resuming
    // asks it for the token: run after it. The device's user is read then, as it may have
    // changed meanwhile.
    setTimeout(() => {
      if (refreshedFor === boundUser) content.resume(refreshedFor);
    }, 0);
  });

  return {
    content,
    onSignedIn(userId) {
      // Bound before resuming, so the connections it starts get this user's token.
      boundUser = userId;
      content.resume(userId);
    },
    onSessionEnded() {
      content.pause();
    },
    stop() {
      data.subscription.unsubscribe();
    },
  };
}
