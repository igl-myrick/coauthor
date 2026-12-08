import '@fontsource-variable/inter';
import 'ply-css/dist/css/ply.min.css';
// After ply: same specificity as ply's :root, so order decides.
import './theme/theme.css';
import { createLocalDatabase } from '@coauthor/sync';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startAuthSession } from './auth/session';
import { createSignInProblemStore } from './auth/sign-in-problem';
import { createQueryClient } from './query-client';
import { createAppRouter } from './router';
import { createSupabase, readSupabaseConfig } from './supabase';

const root = document.getElementById('root');
if (root === null) {
  throw new Error('index.html has no #root element');
}

// The app's one local database (metadata and document content) and Supabase client.
const db = createLocalDatabase('coauthor');
const supabase = createSupabase(readSupabaseConfig(import.meta.env));
const signInProblems = createSignInProblemStore();
const router = createAppRouter({ db, supabase, signInProblems });

startAuthSession(supabase, db, {
  onSignedIn: () => {
    signInProblems.setState({ problem: null });
    // Re-run the route guards: the sign-in page sends a now signed-in user home.
    void router.invalidate();
  },
  onSignInFailed: (problem, cause) => {
    signInProblems.setState({ problem });
    console.warn('Sign-in did not open the app', cause);
  },
  onError: (error) => {
    console.warn('Sign-in follow-up failed', error);
  },
});

createRoot(root).render(
  <StrictMode>
    <App router={router} queryClient={createQueryClient()} />
  </StrictMode>,
);
