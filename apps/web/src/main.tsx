import '@fontsource-variable/inter';
import 'ply-css/dist/css/ply.min.css';
// After ply: same specificity as ply's :root, so order decides.
import './theme/theme.css';
import type { Uuid } from '@coauthor/shared';
import { createLocalDatabase } from '@coauthor/sync';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startAuthSession } from './auth/session';
import { createSessionStatusStore } from './auth/session-status';
import { createSignInProblemStore } from './auth/sign-in-problem';
import { askBeforeLeaving } from './content/ask-before-leaving';
import { startBackgroundUpload } from './content/background-upload';
import { readCollabUrl } from './content/collab-url';
import { wireContentAuth } from './content/content-auth';
import { createContentManager } from './content/content-manager';
import { createOutdatedStore } from './content/outdated-store';
import { createQueryClient } from './query-client';
import { createAppRouter } from './router';
import { createWaitingLink, tabStorage } from './share-link/waiting-link';
import { createSupabase, readSupabaseConfig } from './supabase';
import { startSync } from './sync/start-sync';
import { createSyncStatus } from './sync/sync-status';
import { stopOnUpgrade } from './upgrade/stop-on-upgrade';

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
// with no user; the session wiring gives it one, and resumes it on refreshed tokens. Its
// token source answers only for the device's user (read on every authentication).
const contentAuth = wireContentAuth(supabase, (getToken) =>
  createContentManager({ db, url: readCollabUrl(import.meta.env), outdated, getToken }),
);
const { content } = contentAuth;
askBeforeLeaving(content);
// Pushes the outbox and pulls changes while a user is signed in; null where Web Locks are
// missing (plain-HTTP LAN testing), so the app runs there without syncing.
const syncWorker = startSync(db, supabase);
// Uploads what was left in documents closed before the server had it, one tab at a time; null
// where Web Locks are missing.
const backgroundUpload = startBackgroundUpload({ db, content });
// What the rail and the lists say about syncing.
const syncStatus = createSyncStatus({ db, worker: syncWorker, content, sessionStatus });
stopOnUpgrade(db, { syncWorker, backgroundUpload, contentAuth, syncStatus });
const syncNow = () => {
  void syncWorker?.syncNow();
};
const uploadNow = () => {
  backgroundUpload?.uploadNow();
};
/** The device's user has a live session: after a sign-in, or once an ended one is back. */
const onSignedIn = (userId: Uuid) => {
  signInProblems.setState({ problem: null });
  sessionStatus.setState({ hasSession: true });
  // A run now, which also ends a pause from an expired session.
  syncNow();
  // Connects this user's open documents, including any paused for want of a token, and
  // closes any opened for someone else.
  contentAuth.onSignedIn(userId);
  // After it: uploads are refused until the manager is resumed for this user.
  uploadNow();
  // Re-run the route guards: the sign-in page sends a now signed-in user home.
  void router.invalidate();
};
const router = createAppRouter({
  db,
  supabase,
  signInProblems,
  sessionStatus,
  content,
  outdated,
  syncStatus,
  syncNow,
  uploadNow,
  waitingLink: createWaitingLink(tabStorage()),
  onSessionBack: onSignedIn,
});

startAuthSession(supabase, db, {
  onSignedIn,
  onSignInFailed: (problem, cause) => {
    signInProblems.setState({ problem });
    console.warn('Sign-in did not open the app', cause);
  },
  onSessionEnded: () => {
    sessionStatus.setState({ hasSession: false });
    // Editing goes on; only the connections stop until a session is back.
    contentAuth.onSessionEnded();
  },
  // The sync above can finish before the invites are accepted.
  onInvitesAccepted: syncNow,
  onError: (error) => {
    console.warn('Sign-in follow-up failed', error);
  },
});

createRoot(root).render(
  <StrictMode>
    <App router={router} queryClient={createQueryClient()} db={db} />
  </StrictMode>,
);
