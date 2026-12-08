import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { PreferencesStoreProvider } from './PreferencesStoreProvider';
import type { createAppRouter } from './router';
import { ThemeController } from './theme/ThemeController';
import { UiStoreProvider } from './UiStoreProvider';

export function App({
  router,
  queryClient,
}: {
  router: ReturnType<typeof createAppRouter>;
  queryClient: QueryClient;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <PreferencesStoreProvider>
        <ThemeController />
        <UiStoreProvider>
          <RouterProvider router={router} />
        </UiStoreProvider>
      </PreferencesStoreProvider>
    </QueryClientProvider>
  );
}
