import { readThreads, threadsMap, type Thread } from '@coauthor/editor/comments';
import { useMemo, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';

const NONE: readonly Thread[] = [];
const noSubscription = () => () => undefined;
const none = () => NONE;

/** The comments doc's threads, kept live; the same array while nothing changes. */
export function useThreads(comments: Y.Doc | null): readonly Thread[] {
  const store = useMemo(() => (comments === null ? null : threadStore(comments)), [comments]);
  return useSyncExternalStore(store?.subscribe ?? noSubscription, store?.read ?? none);
}

function threadStore(comments: Y.Doc) {
  let threads: readonly Thread[] | null = null;
  return {
    read: () => (threads ??= readThreads(comments)),
    subscribe: (onChange: () => void) => {
      const changed = () => {
        threads = null;
        onChange();
      };
      threadsMap(comments).observeDeep(changed);
      return () => {
        threadsMap(comments).unobserveDeep(changed);
      };
    },
  };
}
