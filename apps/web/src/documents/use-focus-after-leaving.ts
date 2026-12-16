import type { Uuid } from '@coauthor/shared';
import { useCallback, useEffect, useRef, type RefObject } from 'react';

/**
 * Moves focus when an action takes its row out of the list: to the menu of the row that took
 * its place, else of the one before it, else to the heading. Only if focus went with the row,
 * so it is never taken from where the user has moved it.
 *
 * Call the result with the row's ID before the write. It returns a cancel, for a write that
 * fails and leaves the row where it is.
 */
export function useFocusAfterLeaving({
  shown,
  list,
  heading,
}: {
  /** The IDs on screen, in order, after any search. */
  shown: readonly Uuid[];
  list: RefObject<HTMLElement | null>;
  heading: RefObject<HTMLElement | null>;
}): (id: Uuid) => () => void {
  const latest = useRef(shown);
  // The row on its way out, and its place in the list, until it has left.
  const leaving = useRef<{ id: Uuid; position: number } | null>(null);

  useEffect(() => {
    latest.current = shown;
    const gone = leaving.current;
    if (gone === null || shown.includes(gone.id)) return;
    leaving.current = null;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const menus = [
      ...(list.current?.querySelectorAll<HTMLElement>('.item-row-menu .menu > button') ?? []),
    ];
    const next = menus[gone.position] ?? menus[gone.position - 1] ?? heading.current;
    next?.focus();
  });

  return useCallback((id) => {
    const record = { id, position: latest.current.indexOf(id) };
    leaving.current = record;
    return () => {
      if (leaving.current === record) leaving.current = null;
    };
  }, []);
}
