import type { Editor } from '@tiptap/react';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Keeps an element beside the document's text: calls `place` with it when it is drawn, and again
 * when the text moves or the element, a `data-card` in it or the page changes size. Once a frame,
 * before it is drawn, so a keystroke isn't kept waiting and edits arriving together are placed
 * once. `cards` names the cards inside, so new ones are watched too.
 */
export function useBesideText(
  editor: Editor,
  ref: RefObject<HTMLElement | null>,
  place: (element: HTMLElement) => void,
  cards = '',
): void {
  // Edits move the text without the element being drawn again: always the latest `place`.
  const latest = useRef(place);
  useLayoutEffect(() => {
    latest.current = place;
    if (ref.current !== null) place(ref.current);
  });

  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    let frame: number | null = null;
    const again = () => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        latest.current(element);
      });
    };
    editor.on('transaction', again);
    const observer = new ResizeObserver(again);
    observer.observe(element);
    for (const card of element.querySelectorAll('[data-card]')) observer.observe(card);
    observer.observe(editor.view.dom);
    window.addEventListener('resize', again);
    return () => {
      editor.off('transaction', again);
      observer.disconnect();
      window.removeEventListener('resize', again);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [editor, ref, cards]);
}

/** Sets a style only when it changes: a write, even of the same value, has the page laid out again. */
export function setStyle(
  element: HTMLElement,
  property: 'top' | 'left' | 'minHeight',
  value: string,
): void {
  if (element.style[property] !== value) element.style[property] = value;
}
