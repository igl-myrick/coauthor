import type { LocalDatabase } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createRouter, type RouterHistory } from '@tanstack/react-router';
import type { SessionStatusStore } from './auth/session-status';
import type { SignInProblemStore } from './auth/sign-in-problem';
import { routeTree } from './routeTree.gen';

/** What every route can reach. Loaders and guards read the local database, never the network. */
export type RouterContext = {
  db: LocalDatabase;
  supabase: SupabaseClient;
  signInProblems: SignInProblemStore;
  sessionStatus: SessionStatusStore;
};

export function createAppRouter(context: RouterContext, options: { history?: RouterHistory } = {}) {
  return createRouter({ routeTree, context, history: options.history });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
  interface StaticDataRouteOption {
    /** On phones, the route draws its own top bar with `PhoneMenuButton`; the shell's is hidden. */
    ownTopBar?: boolean;
  }
}
