import type { Uuid } from '@coauthor/shared';
import { useMemo, useSyncExternalStore } from 'react';
import type { ConnectionState } from '../content/connection-state';
import type { ContentManager } from '../content/content-manager';

const noSubscription = () => () => undefined;
const nothing = () => null;

/**
 * The connection states of a document already open on this device for `userId`, its content's
 * and its comments', kept live; `null` while it isn't open (it is never opened for this).
 */
export function useOpenConnections(
  content: ContentManager,
  documentId: Uuid,
  userId: Uuid,
): { content: ConnectionState | null; comments: ConnectionState | null } {
  const watch = useMemo(() => content.observe(documentId, userId), [content, documentId, userId]);
  const subscribe = watch === null ? noSubscription : watch.subscribe;
  return {
    content: useSyncExternalStore(subscribe, watch === null ? nothing : watch.getState),
    comments: useSyncExternalStore(subscribe, watch === null ? nothing : watch.getCommentsState),
  };
}
