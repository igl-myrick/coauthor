import { threadPlacements } from '@coauthor/editor/comments';
import type { Editor } from '@tiptap/react';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { Thread } from '@coauthor/editor/comments';
import type { ArrangedThreads } from './arrange-threads';
import { CommentThread } from './CommentThread';
import { layoutCards } from './layout-cards';
import { OffPageThreads } from './OffPageThreads';
import type { ThreadsShared } from './thread-shared';
import './CommentsMargin.css';

const GAP = 8;
const COMPOSER = 'composer';

/**
 * Threads in a margin beside the page (comments design, "Where threads show"): a card per open
 * thread, level with its text; cards that would overlap move down, and the selected one stays
 * level. The composer is a card too. Detached and waiting threads come last. Nothing here moves
 * focus or scrolls: a thread arriving from someone else stays out of the way.
 */
export function CommentsMargin({
  editor,
  arranged,
  composer,
  ...shared
}: {
  editor: Editor;
  arranged: ArrangedThreads;
  /** The composer, at the text it is about; null when none is open. */
  composer: { from: number; content: ReactNode } | null;
} & ThreadsShared) {
  const marginRef = useRef<HTMLElement>(null);
  const { selected } = shared;
  const composerFrom = composer?.from ?? null;

  useLayoutEffect(() => {
    if (marginRef.current !== null) {
      layoutMargin(marginRef.current, editor, arranged.open, composerFrom, selected);
    }
  });

  // Text moves as people type, and cards grow as they write: lay out again on either.
  useEffect(() => {
    const margin = marginRef.current;
    if (margin === null) return;
    // Once a frame, before it is drawn: a keystroke isn't kept waiting on the margin, and edits
    // arriving together are laid out once.
    let frame: number | null = null;
    const layout = () => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        layoutMargin(margin, editor, arranged.open, composerFrom, selected);
      });
    };
    editor.on('transaction', layout);
    const observer = new ResizeObserver(layout);
    observer.observe(margin);
    for (const card of margin.querySelectorAll('[data-card]')) observer.observe(card);
    observer.observe(editor.view.dom);
    return () => {
      editor.off('transaction', layout);
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [editor, arranged.open, composerFrom, selected]);

  return (
    <aside ref={marginRef} className="comments-margin" aria-label="Comments">
      {composer !== null && (
        <div data-card={COMPOSER} className="comments-margin-card">
          {composer.content}
        </div>
      )}
      {arranged.open.map((thread) => (
        <div key={thread.id} data-card={thread.id} className="comments-margin-card">
          <CommentThread
            thread={thread}
            kind="placed"
            {...shared}
            selected={selected === thread.id}
            onSelect={() => {
              shared.onSelect(thread.id);
            }}
          />
        </div>
      ))}
      <div className="comments-margin-off-page">
        <OffPageThreads arranged={arranged} {...shared} />
      </div>
    </aside>
  );
}

/** Places each card level with its text, as `layoutCards` arranges them, and the rest below. */
function layoutMargin(
  margin: HTMLElement,
  editor: Editor,
  open: readonly Thread[],
  composerFrom: number | null,
  selected: string | null,
): void {
  const cards = new Map<string, HTMLElement>();
  for (const card of margin.querySelectorAll<HTMLElement>('[data-card]')) {
    cards.set(card.dataset['card'] ?? '', card);
  }
  const origin = margin.getBoundingClientRect().top;
  const at = (pos: number) => {
    try {
      return Math.max(0, editor.view.coordsAtPos(pos).top - origin);
    } catch {
      // Not laid out (a test, or the editor going away): top of the margin.
      return 0;
    }
  };
  const placements = threadPlacements(editor.state);
  // After a content error no thread is placed: they stack from the top, oldest first.
  const anchors = open.map((thread) => {
    const place = placements.get(thread.id);
    return { id: thread.id, from: place?.status === 'placed' ? place.from : 0 };
  });
  if (composerFrom !== null) anchors.push({ id: COMPOSER, from: composerFrom });
  // Stable: equal starts keep the open threads' order, the composer after them.
  anchors.sort((a, b) => a.from - b.from);
  // Each card's highlight, where it has one: its top is cheaper to read than the text's, and
  // always current.
  const highlights = new Map<string, HTMLElement>();
  for (const highlight of editor.view.dom.querySelectorAll<HTMLElement>('[data-thread-id]')) {
    const id = highlight.dataset['threadId'] ?? '';
    if (!highlights.has(id)) highlights.set(id, highlight);
  }
  // The composer's is its preview, which moves with edits its `from` was taken before.
  const preview = editor.view.dom.querySelector<HTMLElement>('.comment-highlight-preview');
  if (preview !== null) highlights.set(COMPOSER, preview);
  const boxes = anchors.flatMap(({ id, from }) => {
    const card = cards.get(id);
    const highlight = highlights.get(id);
    const top =
      highlight === undefined
        ? at(from)
        : Math.max(0, highlight.getBoundingClientRect().top - origin);
    return card === undefined ? [] : [{ id, top, height: card.offsetHeight }];
  });
  // In the order they are on the page; stable, so a line's cards keep the order above.
  boxes.sort((a, b) => a.top - b.top);
  const tops = layoutCards(boxes, composerFrom !== null ? COMPOSER : selected, GAP);
  let bottom = 0;
  for (const { id, height } of boxes) {
    const top = tops.get(id) ?? 0;
    const card = cards.get(id);
    if (card !== undefined) setStyle(card, 'top', `${top}px`);
    bottom = Math.max(bottom, top + height);
  }
  const offPage = margin.querySelector<HTMLElement>('.comments-margin-off-page');
  if (offPage !== null) setStyle(offPage, 'top', `${bottom + GAP * 2}px`);
  setStyle(margin, 'minHeight', `${bottom + (offPage?.offsetHeight ?? 0) + GAP * 2}px`);
}

/** Sets a style only when it changes: a write, even of the same value, has the page laid out again. */
function setStyle(element: HTMLElement, property: 'top' | 'minHeight', value: string): void {
  if (element.style[property] !== value) element.style[property] = value;
}
