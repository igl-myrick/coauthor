import { QueryClient } from '@tanstack/react-query';

// TanStack Query holds online-only server data (user search, invites,
// share-link lookup). Metadata lives in Dexie and never goes in this cache.
export function createQueryClient(): QueryClient {
  return new QueryClient();
}
