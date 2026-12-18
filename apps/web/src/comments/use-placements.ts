import { threadPlacements, type Placement } from '@coauthor/editor/comments';
import type { Editor } from '@tiptap/react';
import { useCallback, useRef, useSyncExternalStore } from 'react';

type Placements = ReadonlyMap<string, Placement>;

const NONE: Placements = new Map();

/**
 * Threads that are placed, in document order, and the others with their status. Threads that
 * start together are a group, which the list orders by age: coming together or apart changes it.
 */
function arrangement(placements: Placements): string {
  const starts = new Map<number, string[]>();
  const others: string[] = [];
  for (const [id, place] of placements) {
    if (place.status === 'placed') starts.set(place.from, [...(starts.get(place.from) ?? []), id]);
    else others.push(`${id}:${place.status}`);
  }
  const placed = [...starts].sort(([a], [b]) => a - b).map(([, ids]) => ids.sort().join('='));
  return [...placed, '|', ...others.sort()].join(',');
}

/**
 * Where each thread is in the editor's document, for arranging them: a new map only when their
 * order or a status changes. Typing that only shifts them keeps the same map, so the screen
 * doesn't re-render on each keystroke; what needs exact positions (the margin, the highlights)
 * reads them from the editor.
 */
export function usePlacements(editor: Editor | null): Placements {
  const last = useRef<{ map: Placements; key: string }>({ map: NONE, key: '' });
  const subscribe = useCallback(
    (onChange: () => void) => {
      editor?.on('transaction', onChange);
      return () => {
        editor?.off('transaction', onChange);
      };
    },
    [editor],
  );
  return useSyncExternalStore(subscribe, () => {
    const map = editor === null || editor.isDestroyed ? NONE : threadPlacements(editor.state);
    if (map === last.current.map) return map;
    const key = arrangement(map);
    if (key === last.current.key) return last.current.map;
    last.current = { map, key };
    return map;
  });
}
