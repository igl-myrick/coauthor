import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import type { createAppRouter } from './router';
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
      <UiStoreProvider>
        <RouterProvider router={router} />
      </UiStoreProvider>
    </QueryClientProvider>
  );
}
