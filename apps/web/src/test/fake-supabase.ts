import type { AuthChangeEvent, Session, SupabaseClient } from '@supabase/supabase-js';
import { vi } from 'vitest';

type Listener = (event: AuthChangeEvent, session: Session | null) => void;

/**
 * A stand-in for the parts of the Supabase client the app uses. `emit` plays an auth event
 * to every subscriber, as Supabase would.
 */
export function fakeSupabase() {
  const listeners = new Set<Listener>();
  const auth = {
    onAuthStateChange: vi.fn((listener: Listener) => {
      listeners.add(listener);
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              listeners.delete(listener);
            },
          },
        },
      };
    }),
    getSession: vi.fn(() =>
      Promise.resolve({ data: { session: null as Session | null }, error: null }),
    ),
    signInWithOAuth: vi.fn(() => Promise.resolve({ data: {}, error: null as Error | null })),
    signInWithPassword: vi.fn(() => Promise.resolve({ data: {}, error: null as Error | null })),
    signUp: vi.fn(() => Promise.resolve({ data: {}, error: null as Error | null })),
    signOut: vi.fn(() => Promise.resolve({ error: null })),
  };
  // `list_invites` and `list_share_links` return rows; typed as the others' count, which most tests set.
  const rpc = vi.fn((name?: string) =>
    Promise.resolve({
      data: (name === 'list_invites' || name === 'list_share_links' ? [] : 0) as number,
      error: null as Error | null,
    }),
  );

  return {
    client: { auth, rpc } as unknown as SupabaseClient,
    auth,
    rpc,
    emit(event: AuthChangeEvent, userId: string | null) {
      const session = userId === null ? null : ({ user: { id: userId } } as Session);
      for (const listener of listeners) listener(event, session);
    },
  };
}
