import type { LocalDatabase } from '@coauthor/sync';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import { PreferencesStoreProvider } from './PreferencesStoreProvider';
import type { createAppRouter } from './router';
import { ThemeController } from './theme/ThemeController';
import type { UiStore } from './ui-store';
import { UiStoreProvider } from './UiStoreProvider';
import { AppUpdatedScreen } from './upgrade/AppUpdatedScreen';

function reloadPage(): void {
  window.location.reload();
}

export function App({
  router,
  queryClient,
  db,
  uiStore,
  onReload = reloadPage,
}: {
  router: ReturnType<typeof createAppRouter>;
  queryClient: QueryClient;
  /** Watched for an upgrade by a newer version of the app, after which only a reload helps. */
  db: LocalDatabase;
  /** For tests: a UI store to drive from outside. */
  uiStore?: UiStore;
  /** For tests, where the page can't reload. */
  onReload?: () => void;
}) {
  const upgraded = useSyncExternalStore(
    (listener) => db.onUpgradedElsewhere(listener),
    () => db.upgradedElsewhere,
  );
  return (
    <QueryClientProvider client={queryClient}>
      <PreferencesStoreProvider>
        <ThemeController />
        <UiStoreProvider store={uiStore}>
          {upgraded ? <AppUpdatedScreen onReload={onReload} /> : <RouterProvider router={router} />}
        </UiStoreProvider>
      </PreferencesStoreProvider>
    </QueryClientProvider>
  );
}
