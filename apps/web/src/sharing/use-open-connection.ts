import type { Uuid } from '@coauthor/shared';
import { useMemo, useSyncExternalStore } from 'react';
import type { ConnectionState } from '../content/connection-state';
import type { ContentManager } from '../content/content-manager';

const noSubscription = () => () => undefined;
const nothing = () => null;

/**
 * The connection state of a document already open on this device for `userId`, kept live;
 * `null` while it isn't open (it is never opened for this).
 */
export function useOpenConnectionState(
  content: ContentManager,
  documentId: Uuid,
  userId: Uuid,
): ConnectionState | null {
  const watch = useMemo(() => content.observe(documentId, userId), [content, documentId, userId]);
  return useSyncExternalStore(
    watch === null ? noSubscription : watch.subscribe,
    watch === null ? nothing : watch.getState,
  );
}
