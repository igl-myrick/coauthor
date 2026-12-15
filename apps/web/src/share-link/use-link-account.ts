import type { Uuid } from '@coauthor/shared';
import type { User } from '@supabase/supabase-js';
import { useRouteContext } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useHasSession } from '../auth/session-status';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';
import { useOnline } from '../net/use-online';
import { askSessionUntilKnown } from './ask-session';

/** The account a share link would give access to. */
export type LinkAccount = { id: Uuid; name: string | null; email: string | null };

/** The name the database gives the user's profile (`_sync_profile_from_auth`), if any. */
function nameOf({ user_metadata: metadata }: User): string | null {
  for (const key of ['full_name', 'name', 'user_name']) {
    const value: unknown = metadata[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return null;
}

/**
 * The account to name before a share link opens: the Supabase session's user, since the
 * server gives that one access, and the local profile may not be here yet. `undefined` while
 * unknown, which includes a session that isn't (yet) the device's user, `userId`. Offline, the
 * local profile stands in.
 */
export function useLinkAccount(userId: Uuid): LinkAccount | undefined {
  const { supabase, db } = useRouteContext({ from: '__root__' });
  const online = useOnline();
  const hasSession = useHasSession();
  const [account, setAccount] = useState<LinkAccount | null>(null);
  const profile = useKeyedLiveQuery(userId, async () => (await db.profiles.get(userId)) ?? null, [
    db,
  ]);

  useEffect(() => {
    // Offline, asking could start a token refresh that fails, and Supabase then waits a minute.
    if (hasSession !== true || !online) return;
    return askSessionUntilKnown(supabase, (session) => {
      if (session === 'none') return;
      const { user } = session;
      setAccount({ id: user.id, name: nameOf(user), email: user.email ?? null });
    });
  }, [supabase, online, hasSession, userId]);

  if (account?.id === userId) return account;
  if (online || profile === undefined) return undefined;
  return { id: userId, name: profile?.displayName ?? null, email: profile?.email ?? null };
}
