import { createLocalDatabase, type LocalDatabase } from '@coauthor/sync';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { App } from '../App';
import { createSessionStatusStore } from '../auth/session-status';
import { createSignInProblemStore } from '../auth/sign-in-problem';
import { createOutdatedStore } from '../content/outdated-store';
import { createQueryClient } from '../query-client';
import { createAppRouter } from '../router';
import { createWaitingLink } from '../share-link/waiting-link';
import { createUiStore } from '../ui-store';
import { fakeContentManager } from './fake-content';
import { fakeSupabase } from './fake-supabase';
import { fakeSyncStatus } from './fake-sync-status';

/** A local database, by default a fresh one with a unique name; delete it after the test. */
export function testDatabase(name = `test-${uuidv7()}`): LocalDatabase {
  return createLocalDatabase(name);
}

/** A `Storage` held in memory, so a test's store starts empty and leaves nothing behind. */
export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => {
      items.clear();
    },
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}

/**
 * Renders the whole app at `path` against `db`, a fake Supabase client and a fake content
 * manager (real content, no collab server; `content` drives and records it).
 */
export function renderApp(db: LocalDatabase, path: string, supabase = fakeSupabase()) {
  const signInProblems = createSignInProblemStore();
  const sessionStatus = createSessionStatusStore();
  const content = fakeContentManager(db);
  const outdated = createOutdatedStore({ storage: memoryStorage(), window: undefined });
  const syncStatus = fakeSyncStatus();
  const syncNow = vi.fn();
  const uploadNow = vi.fn();
  const waitingLink = createWaitingLink(memoryStorage());
  const onSessionBack = vi.fn<(userId: Uuid) => void>(() => {
    sessionStatus.setState({ hasSession: true });
  });
  const router = createAppRouter(
    {
      db,
      supabase: supabase.client,
      signInProblems,
      sessionStatus,
      content: content.manager,
      outdated,
      syncStatus,
      syncNow,
      uploadNow,
      waitingLink,
      onSessionBack,
    },
    { history: createMemoryHistory({ initialEntries: [path] }) },
  );
  const uiStore = createUiStore();
  const onReload = vi.fn<() => void>();
  render(
    <App
      router={router}
      queryClient={createQueryClient()}
      db={db}
      uiStore={uiStore}
      onReload={onReload}
    />,
  );
  return {
    router,
    supabase,
    signInProblems,
    sessionStatus,
    content,
    outdated,
    syncStatus,
    uiStore,
    syncNow,
    uploadNow,
    waitingLink,
    onSessionBack,
    onReload,
  };
}
