import '@fontsource-variable/inter';
import 'ply-css/dist/css/ply.min.css';
// After ply: same specificity as ply's :root, so order decides.
import './theme/theme.css';
import { createLocalDatabase } from '@coauthor/sync';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startAuthSession } from './auth/session';
import { createSessionStatusStore } from './auth/session-status';
import { createSignInProblemStore } from './auth/sign-in-problem';
import { readCollabUrl } from './content/collab-url';
import { createContentManager } from './content/content-manager';
import { createOutdatedStore } from './content/outdated-store';
import { createQueryClient } from './query-client';
import { createAppRouter } from './router';
import { createSupabase, readSupabaseConfig } from './supabase';
import { startSync } from './sync/start-sync';

const root = document.getElementById('root');
if (root === null) {
  throw new Error('index.html has no #root element');
}

// The app's one local database (metadata and document content) and Supabase client.
const db = createLocalDatabase('coauthor');
const supabase = createSupabase(readSupabaseConfig(import.meta.env));
const signInProblems = createSignInProblemStore();
const sessionStatus = createSessionStatusStore();
// Whether this app is too old to edit, remembered on this device (ADR 0004).
const outdated = createOutdatedStore();
// Every open document's content and its connection to the collab server. It starts paused
// with no user; the session wiring below gives it one.
const content = createContentManager({
  db,
  url: readCollabUrl(import.meta.env),
  outdated,
  // Read on every authentication, so a reconnect uses the refreshed token. Without a
  // session the manager pauses instead of connecting with an empty token.
  getToken: async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  },
});
const router = createAppRouter({ db, supabase, signInProblems, sessionStatus, content, outdated });
// Pushes the outbox and pulls changes while a user is signed in; null where Web Locks are
// missing (plain-HTTP LAN testing), so the app runs there without syncing.
const syncWorker = startSync(db, supabase);

startAuthSession(supabase, db, {
  onSignedIn: (userId) => {
    signInProblems.setState({ problem: null });
    sessionStatus.setState({ hasSession: true });
    // A run now, which also ends a pause from an expired session.
    void syncWorker?.syncNow();
    // Connects the open documents again, including any paused for want of a token. For
    // another user it closes the previous user's documents first.
    content.resume(userId);
    // Re-run the route guards: the sign-in page sends a now signed-in user home.
    void router.invalidate();
  },
  onSignInFailed: (problem, cause) => {
    signInProblems.setState({ problem });
    console.warn('Sign-in did not open the app', cause);
  },
  onSessionEnded: () => {
    sessionStatus.setState({ hasSession: false });
    // Editing goes on; only the connections stop until a session is back.
    content.pause();
  },
  onError: (error) => {
    console.warn('Sign-in follow-up failed', error);
  },
});

// A refreshed token also ends a pause from a token the server refused. Supabase calls made
// inside this callback can deadlock its auth lock, and resuming asks it for the token: run
// after it.
supabase.auth.onAuthStateChange((event, session) => {
  if (event !== 'TOKEN_REFRESHED' || session === null) return;
  const userId = session.user.id;
  setTimeout(() => {
    content.resume(userId);
  }, 0);
});

createRoot(root).render(
  <StrictMode>
    <App router={router} queryClient={createQueryClient()} />
  </StrictMode>,
);
