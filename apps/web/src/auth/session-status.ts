import { useRouteContext } from '@tanstack/react-router';
import { createStore, useStore, type StoreApi } from 'zustand';

export type SessionStatus = {
  /**
   * Whether Supabase holds a session. `null` until the first auth event says. A user can be
   * signed in on this device (the local database's user) with no session: Supabase dropped
   * it, so syncing is paused until they sign in again. Local editing goes on.
   */
  hasSession: boolean | null;
};

/** Ephemeral UI state: written by the auth session (outside React), read by the screens. */
export type SessionStatusStore = StoreApi<SessionStatus>;

export function createSessionStatusStore(): SessionStatusStore {
  return createStore<SessionStatus>()(() => ({ hasSession: null }));
}

export function useHasSession(): boolean | null {
  const { sessionStatus } = useRouteContext({ from: '__root__' });
  return useStore(sessionStatus, (state) => state.hasSession);
}
