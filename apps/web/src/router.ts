import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createRouter, type RouterHistory } from '@tanstack/react-router';
import type { SessionStatusStore } from './auth/session-status';
import type { SignInProblemStore } from './auth/sign-in-problem';
import type { ContentManager } from './content/content-manager';
import type { OutdatedStore } from './content/outdated-store';
import { routeTree } from './routeTree.gen';
import type { WaitingLink } from './share-link/waiting-link';
import type { SyncStatusSource } from './sync/sync-status';

/** What every route can reach. Loaders and guards read the local database, never the network. */
export type RouterContext = {
  db: LocalDatabase;
  supabase: SupabaseClient;
  signInProblems: SignInProblemStore;
  sessionStatus: SessionStatusStore;
  /** Every open document's content and its connection to the collab server. */
  content: ContentManager;
  /** Whether this app is too old to edit (ADR 0004). */
  outdated: OutdatedStore;
  /** How syncing stands in this tab: read it with `useSyncStatus`. */
  syncStatus: SyncStatusSource;
  /** Asks for a metadata sync now, after an online RPC changed access on the server. */
  syncNow: () => void;
  /** Asks for a look now for changes to upload in closed documents. */
  uploadNow: () => void;
  /** The share link this tab opened, until its document does. */
  waitingLink: WaitingLink;
  /**
   * Supabase has the device's user's session after all, once the session had ended in this
   * tab: syncing and open documents carry on, as after a sign-in.
   */
  onSessionBack: (userId: Uuid) => void;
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
