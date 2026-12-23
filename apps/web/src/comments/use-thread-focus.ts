import type { Editor } from '@tiptap/react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

const threadElement = (id: string) =>
  document.querySelector<HTMLElement>(`article[data-thread-id="${CSS.escape(id)}"]`);

/** Focus went with what had it: nobody has moved it anywhere else. */
const focusIsLost = () =>
  document.activeElement === null || document.activeElement === document.body;

export type ThreadFocus = {
  /**
   * Scrolls a thread into view, or moves focus to it: now if it is on screen, else once a render
   * brings it.
   */
  bring: (id: string, how: { scroll?: boolean; focus?: boolean }) => void;
  /** Moves focus back to the text. */
  toText: () => void;
  /** The card someone was in has gone, and focus with it. */
  lostWithCard: () => boolean;
};

/**
 * Where focus is among the document's threads. It moves only on what this person did: to a
 * thread they asked for, or past one that went while they were in it (its last comment deleted, or
 * resolved, or reopened from under Resolved): to the next on screen, else the one before, else the text. In a card there is no
 * other on screen.
 */
export function useThreadFocus({
  editor,
  listed,
  resolved,
}: {
  editor: Editor;
  /** The IDs of the threads that show, in order; resolved ones aside. */
  listed: string[];
  /** The IDs of those under Resolved, in order. */
  resolved: string[];
}): ThreadFocus {
  const toFocus = useRef<string | null>(null);
  const toScroll = useRef<string | null>(null);
  const settle = useCallback(() => {
    const scrolling = toScroll.current === null ? null : threadElement(toScroll.current);
    if (scrolling !== null) {
      toScroll.current = null;
      scrolling.scrollIntoView({ block: 'nearest' });
    }
    const focusing = toFocus.current === null ? null : threadElement(toFocus.current);
    if (focusing !== null) {
      toFocus.current = null;
      focusing.focus();
    }
  }, []);
  // After every render: any of them can bring the thread.
  useEffect(settle);

  // ProseMirror's own focus does nothing on a read-only page, which viewers and commenters have;
  // the page is still focusable (4.10a), so it is focused itself there.
  const toText = useCallback(() => {
    if (editor.view.editable) editor.view.focus();
    else editor.view.dom.focus({ preventScroll: true });
  }, [editor]);

  const focusedThread = useRef<string | null>(null);
  const focusInCard = useRef(false);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Element | null;
      const thread = target?.closest?.('article[data-thread-id]');
      focusedThread.current =
        thread instanceof HTMLElement ? (thread.dataset['threadId'] ?? null) : null;
      focusInCard.current = target?.closest?.('.thread-card') != null;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
    };
  }, []);

  const before = useRef({ listed, resolved });
  useLayoutEffect(() => {
    const was = before.current;
    before.current = { listed, resolved };
    const gone = focusedThread.current;
    if (gone === null || !focusIsLost()) return;
    const left = [
      { previous: was.listed, now: listed },
      { previous: was.resolved, now: resolved },
    ].find(({ previous, now }) => previous.includes(gone) && !now.includes(gone));
    if (left === undefined) return;
    const { previous, now } = left;
    const at = previous.indexOf(gone);
    const next = [...previous.slice(at + 1), ...previous.slice(0, at).reverse()]
      .filter((id) => now.includes(id))
      .map(threadElement)
      .find((element) => element !== null);
    if (next == null) toText();
    else next.focus();
  });

  return useMemo(
    () => ({
      bring: (id, { scroll = false, focus = false }) => {
        if (scroll) toScroll.current = id;
        if (focus) toFocus.current = id;
        settle();
      },
      toText,
      lostWithCard: () => focusIsLost() && focusInCard.current,
    }),
    [settle, toText],
  );
}
