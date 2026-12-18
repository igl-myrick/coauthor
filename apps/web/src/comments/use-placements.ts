import { threadPlacements, type Placement } from '@coauthor/editor/comments';
import type { Editor } from '@tiptap/react';
import { useCallback, useSyncExternalStore } from 'react';

const NONE: ReadonlyMap<string, Placement> = new Map();

/** Where each thread is in the editor's document, kept live; the same map while nothing moves. */
export function usePlacements(editor: Editor | null): ReadonlyMap<string, Placement> {
  const subscribe = useCallback(
    (onChange: () => void) => {
      editor?.on('transaction', onChange);
      return () => {
        editor?.off('transaction', onChange);
      };
    },
    [editor],
  );
  return useSyncExternalStore(subscribe, () =>
    editor === null || editor.isDestroyed ? NONE : threadPlacements(editor.state),
  );
}
