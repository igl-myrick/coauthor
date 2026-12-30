import { useRouteContext } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import type { SyncStatus } from './sync-rules';

/** How syncing stands, kept current. */
export function useSyncStatus(): SyncStatus {
  const { syncStatus } = useRouteContext({ from: '__root__' });
  return useSyncExternalStore(syncStatus.subscribe, syncStatus.getSnapshot);
}
