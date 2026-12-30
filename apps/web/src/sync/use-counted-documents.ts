import type { Uuid } from '@coauthor/shared';
import { useRouteContext } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';

/**
 * The documents counted as waiting, kept current. Apart from `useSyncStatus` so that a list
 * doesn't render again each time only the kind changes, as it does while someone types.
 */
export function useCountedDocuments(): ReadonlySet<Uuid> {
  const { syncStatus } = useRouteContext({ from: '__root__' });
  return useSyncExternalStore(syncStatus.subscribe, () => syncStatus.getSnapshot().counted);
}
