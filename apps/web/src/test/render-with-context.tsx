import { QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import { createSessionStatusStore } from '../auth/session-status';
import { createQueryClient } from '../query-client';
import type { RouterContext } from '../router';
import { fakeSupabase } from './fake-supabase';
import { fakeSyncStatus } from './fake-sync-status';

/**
 * Renders `ui` as the only route of a router whose context holds a fake Supabase client and
 * a session status store and a fake sync status, inside a fresh query client: for components that read the root
 * route's context without needing the whole app.
 */
export async function renderWithContext(
  ui: () => ReactNode,
  supabase = fakeSupabase(),
  syncStatus = fakeSyncStatus(),
) {
  const sessionStatus = createSessionStatusStore();
  const syncNow = vi.fn();
  const uploadNow = vi.fn();
  const context = {
    supabase: supabase.client,
    sessionStatus,
    syncStatus,
    syncNow,
    uploadNow,
  } as unknown as RouterContext;
  const rootRoute = createRootRouteWithContext<RouterContext>()({ component: ui });
  const router = createRouter({
    routeTree: rootRoute,
    context,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const view = render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return { ...view, supabase, sessionStatus, syncStatus, router, syncNow, uploadNow };
}
