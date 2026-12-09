import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { PreferencesStoreProvider } from './PreferencesStoreProvider';
import type { createAppRouter } from './router';
import { ThemeController } from './theme/ThemeController';
import type { UiStore } from './ui-store';
import { UiStoreProvider } from './UiStoreProvider';

export function App({
  router,
  queryClient,
  uiStore,
}: {
  router: ReturnType<typeof createAppRouter>;
  queryClient: QueryClient;
  /** For tests: a UI store to drive from outside. */
  uiStore?: UiStore;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <PreferencesStoreProvider>
        <ThemeController />
        <UiStoreProvider store={uiStore}>
          <RouterProvider router={router} />
        </UiStoreProvider>
      </PreferencesStoreProvider>
    </QueryClientProvider>
  );
}
