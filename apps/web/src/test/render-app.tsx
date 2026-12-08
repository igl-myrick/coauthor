import { createLocalDatabase, type LocalDatabase } from '@coauthor/sync';
import { uuidv7 } from '@coauthor/shared';
import { createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import { App } from '../App';
import { createSessionStatusStore } from '../auth/session-status';
import { createSignInProblemStore } from '../auth/sign-in-problem';
import { createQueryClient } from '../query-client';
import { createAppRouter } from '../router';
import { fakeSupabase } from './fake-supabase';

/** A fresh local database with a unique name; delete it after the test. */
export function testDatabase(): LocalDatabase {
  return createLocalDatabase(`test-${uuidv7()}`);
}

/** Renders the whole app at `path` against `db` and a fake Supabase client. */
export function renderApp(db: LocalDatabase, path: string, supabase = fakeSupabase()) {
  const signInProblems = createSignInProblemStore();
  const sessionStatus = createSessionStatusStore();
  const router = createAppRouter(
    { db, supabase: supabase.client, signInProblems, sessionStatus },
    { history: createMemoryHistory({ initialEntries: [path] }) },
  );
  render(<App router={router} queryClient={createQueryClient()} />);
  return { router, supabase, signInProblems, sessionStatus };
}
