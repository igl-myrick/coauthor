import type { Editor } from '@tiptap/react';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './ThreadCard.css';

const GAP = 8;

/**
 * One thread, or the composer, laid over the page beside its text (4.10f, "The thread card"):
 * below the text's line, its left edge at the text's start and kept inside the page, or above
 * when there is no room below. It sits in the editor's wrapper, so it scrolls with the text and
 * the page never changes width. It closes on Escape, a click outside it, or Tab leaving it,
 * unless it holds unposted text; a click on a highlight is left to the page, which opens that
 * thread instead.
 */
export function ThreadCard({
  editor,
  from,
  to,
  holdsText,
  onClose,
  children,
}: {
  editor: Editor;
  /** The text it is beside: a thread's placement, or the composer's. */
  from: number;
  to: number;
  /** Unposted text inside: then nothing but posting or cancelling closes it. */
  holdsText: boolean;
  onClose: (how: 'escape' | 'outside' | 'tab') => void;
  children: ReactNode;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const wrapper = editor.isDestroyed ? null : editor.view.dom.parentElement;
  const close = useRef({ holdsText, onClose });
  useEffect(() => {
    close.current = { holdsText, onClose };
  });

  useLayoutEffect(() => {
    if (cardRef.current !== null) place(cardRef.current, editor, from, to);
  });

  // Text moves as people type, and the card grows as they write: place it again, once a frame.
  useEffect(() => {
    const card = cardRef.current;
    if (card === null) return;
    let frame: number | null = null;
    const again = () => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        place(card, editor, from, to);
      });
    };
    editor.on('transaction', again);
    const observer = new ResizeObserver(again);
    observer.observe(card);
    observer.observe(editor.view.dom);
    window.addEventListener('resize', again);
    return () => {
      editor.off('transaction', again);
      observer.disconnect();
      window.removeEventListener('resize', again);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [editor, from, to]);

  // A click anywhere else, but not on a highlight: the page opens that thread instead.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (cardRef.current === null || target === null || cardRef.current.contains(target)) return;
      if (target.closest?.('.comment-highlight')) return;
      if (!close.current.holdsText) close.current.onClose('outside');
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, []);

  if (wrapper === null) return null;
  return createPortal(
    <div
      ref={cardRef}
      className="thread-card"
      onKeyDown={(event) => {
        // What is inside handles its own Escape first: a composer's clears its text.
        if (event.key !== 'Escape' || event.defaultPrevented || holdsText) return;
        event.preventDefault();
        onClose('escape');
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        // Focus leaving for nowhere (the window losing it) isn't Tab.
        if (next === null || holdsText) return;
        onClose('tab');
      }}
    >
      {children}
    </div>,
    wrapper,
  );
}

/** Puts the card below its text, or above where there is no room, inside the wrapper's width. */
function place(card: HTMLElement, editor: Editor, from: number, to: number): void {
  const wrapper = card.parentElement;
  if (wrapper === null || editor.isDestroyed) return;
  let start: { top: number; left: number };
  let end: { bottom: number };
  try {
    start = editor.view.coordsAtPos(from);
    end = editor.view.coordsAtPos(to);
  } catch {
    // Positions from before an edit that shortened the document: placed on the next frame.
    return;
  }
  const origin = wrapper.getBoundingClientRect();
  const width = card.offsetWidth;
  const height = card.offsetHeight;
  const below = end.bottom + GAP;
  const fitsBelow = below + height <= window.innerHeight;
  const above = start.top - GAP - height;
  const top = !fitsBelow && above >= 0 ? above : below;
  const left = Math.max(0, Math.min(start.left - origin.left, origin.width - width));
  setStyle(card, 'top', `${Math.round(top - origin.top)}px`);
  setStyle(card, 'left', `${Math.round(left)}px`);
}

/** Sets a style only when it changes: a write, even of the same value, has the page laid out again. */
function setStyle(element: HTMLElement, property: 'top' | 'left', value: string): void {
  if (element.style[property] !== value) element.style[property] = value;
}
