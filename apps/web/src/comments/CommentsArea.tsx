import { draftPlacement, threadPlacements, threadsAt } from '@coauthor/editor/comments';
import type { Editor } from '@tiptap/react';
import { memo, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { usePreferences } from '../preferences-store';
import { useLayout } from '../shell/layout';
import { useUiStore } from '../ui-store';
import type { ArrangedThreads } from './arrange-threads';
import { CommentComposer } from './CommentComposer';
import { CommentsMargin } from './CommentsMargin';
import { CommentsPanel } from './CommentsPanel';
import { CommentThread } from './CommentThread';
import { draftFromSelection, postThread } from './start-comment';
import type { ThreadsShared } from './thread-shared';
import { ThreadCard } from './ThreadCard';
import { useMarginRoom } from './use-margin-room';

type Shared = Omit<ThreadsShared, 'selected' | 'onSelect' | 'onLeave'>;

const threadElement = (id: string) =>
  document.querySelector<HTMLElement>(`article[data-thread-id="${CSS.escape(id)}"]`);

/**
 * Back to the text. ProseMirror's own focus does nothing on a read-only page, which viewers and
 * commenters have; the page is still focusable (4.10a), so it is focused itself there.
 */
function focusText(editor: Editor): void {
  if (editor.view.editable) editor.view.focus();
  else editor.view.dom.focus({ preventScroll: true });
}

const highlightOf = (dom: HTMLElement, id: string) =>
  dom.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(id)}"]`);

/**
 * Where the document's threads show (4.10f, "Where threads show"). By default one at a time: the
 * selected thread, or the composer, in a card beside its text (a sheet with only that thread on
 * phones). With Show all threads, as 4.10c: a margin beside the page where the page area has
 * room, else a side panel that opens with the document. The header's Comments button opens the
 * panel, or a sheet on phones, at every size. It also takes the page's part: a click on a highlight selects its
 * thread (the shortest where they overlap), and the Comment shortcut opens the composer on the
 * selection, or from a caret in a highlight moves focus to its thread. Focus moves only on what
 * this person did: to a thread they posted, or past one they deleted.
 */
export const CommentsArea = memo(function CommentsArea({
  editor,
  arranged,
  selected,
  onSelect,
  contentError,
  pageArea,
  buttonRef,
  ...shared
}: {
  editor: Editor;
  arranged: ArrangedThreads;
  selected: string | null;
  onSelect: (threadId: string | null) => void;
  /** Content this app can't read: positions can't be trusted, and nothing new is anchored. */
  contentError: boolean;
  /** The page area, whose width decides whether the margin fits. */
  pageArea: RefObject<HTMLElement | null>;
  /** The header's Comments button, which focus goes back to when the panel closes. */
  buttonRef: RefObject<HTMLButtonElement | null>;
} & Shared) {
  const layout = useLayout();
  const room = useMarginRoom(pageArea);
  const panelOpen = useUiStore((state) => state.comments.panelOpen);
  const draft = useUiStore((state) => state.comments.composer);
  const focusComposer = useUiStore((state) => state.comments.focusComposer);
  const setComments = useUiStore((state) => state.setComments);
  const { rights, comments, userId, announce } = shared;
  const composer = rights.write && !contentError ? draft : null;

  const showAll = usePreferences((state) => state.showAllThreads);

  const marginShows = showAll && layout === 'desktop' && room === true && !panelOpen;
  // Show all threads without room for the margin: the list is the layout.
  const listIsLayout = showAll && !marginShows;
  const placedSelected =
    selected !== null && !contentError && arranged.open.some(({ id }) => id === selected)
      ? selected
      : null;
  const listOpen = panelOpen || (composer !== null && (listIsLayout || layout === 'phone'));
  // One at a time: the selected thread alone, in a card, or a sheet on phones.
  const single = !showAll && !listOpen && placedSelected !== null;
  const mode = marginShows
    ? 'margin'
    : listOpen || (single && layout === 'phone')
      ? layout === 'phone'
        ? 'sheet'
        : 'panel'
      : !showAll && (composer !== null || placedSelected !== null)
        ? 'card'
        : 'none';

  // Show all threads where the margin doesn't fit: the panel opens with the document, once; closed,
  // it stays closed until the document is next opened.
  const panelOpenedOnce = useRef(false);
  useEffect(() => {
    if (!showAll || layout === 'phone' || room !== false || panelOpenedOnce.current) return;
    panelOpenedOnce.current = true;
    setComments({ panelOpen: true });
  }, [showAll, layout, room, setComments]);

  // A thread to focus once it is on screen, and one to scroll to: done now if it is there,
  // else after the render that brings it.
  const focusThread = useRef<string | null>(null);
  const scrollThread = useRef<string | null>(null);
  const settle = () => {
    const scrolling = scrollThread.current === null ? null : threadElement(scrollThread.current);
    if (scrolling !== null) {
      scrollThread.current = null;
      scrolling.scrollIntoView({ block: 'nearest' });
    }
    const focusing = focusThread.current === null ? null : threadElement(focusThread.current);
    if (focusing !== null) {
      focusThread.current = null;
      focusing.focus();
    }
  };
  const later = (id: string, { focus = false } = {}) => {
    scrollThread.current = id;
    if (focus) focusThread.current = id;
    settle();
  };

  const select = (id: string) => {
    if (id !== selected) onSelect(id);
  };
  /**
   * Selects a thread from the page. One at a time, its card shows; with Show all threads, the
   * panel opens where there is no margin.
   */
  const reveal = (id: string) => {
    select(id);
    if (listIsLayout) setComments({ panelOpen: true });
  };

  // A selection from the URL (or from the page) is shown, in whichever layout applies.
  const known = [arranged.open, arranged.detached, arranged.waiting, arranged.resolved].some(
    (list) => list.some(({ id }) => id === selected),
  );
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (selected === null || !known || revealed.current === selected) return;
    revealed.current = selected;
    const resolved = arranged.resolved.some(({ id }) => id === selected);
    const lost = [...arranged.detached, ...arranged.waiting].some(({ id }) => id === selected);
    if (resolved) setComments({ panelOpen: true, panelView: 'resolved' });
    else if (lost && !marginShows) setComments({ panelOpen: true, panelView: 'lost' });
    else if (listIsLayout) setComments({ panelOpen: true, panelView: 'open' });
    scrollThread.current = selected;
  }, [
    selected,
    known,
    arranged.resolved,
    arranged.detached,
    arranged.waiting,
    marginShows,
    listIsLayout,
    setComments,
  ]);

  // A card's thread whose text goes (someone deleted it) closes the card. Focus moves only if it
  // was in the card, to the text.
  const carded = useRef<string | null>(null);
  const focusInCard = useRef(false);
  useEffect(() => {
    const was = carded.current;
    carded.current = mode === 'card' && composer === null ? placedSelected : null;
    if (was === null || was !== selected || placedSelected === selected) return;
    if (!arranged.detached.some(({ id }) => id === was)) return;
    // The card has gone by now, and focus with it: it was in the card if it was last there.
    const lost = document.activeElement === null || document.activeElement === document.body;
    const inCard = lost && focusInCard.current;
    onSelect(null);
    if (inCard) focusText(editor);
  });

  useEffect(settle);

  // When a thread someone was in goes (its last comment deleted), focus goes to the next one.
  const listed = [...arranged.open, ...arranged.detached, ...arranged.waiting].map(({ id }) => id);
  const before = useRef<string[]>(listed);
  const focusedThread = useRef<string | null>(null);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const thread = (event.target as Element | null)?.closest?.('article[data-thread-id]');
      focusedThread.current =
        thread instanceof HTMLElement ? (thread.dataset['threadId'] ?? null) : null;
      focusInCard.current = (event.target as Element | null)?.closest?.('.thread-card') != null;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
    };
  }, []);
  useLayoutEffect(() => {
    const previous = before.current;
    before.current = listed;
    const gone = focusedThread.current;
    if (gone === null || listed.includes(gone) || !previous.includes(gone)) return;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (!lost) return;
    const after = previous.slice(previous.indexOf(gone) + 1).find((id) => listed.includes(id));
    const next =
      after ??
      [...previous.slice(0, previous.indexOf(gone))].reverse().find((id) => listed.includes(id));
    if (next === undefined) focusText(editor);
    else threadElement(next)?.focus();
  });

  // The page: clicks on highlights, and the Comment shortcut.
  useEffect(() => {
    const dom = editor.view.dom;
    const onClick = (event: MouseEvent) => {
      const highlight = (event.target as Element | null)?.closest?.('.comment-highlight');
      if (!highlight || !editor.state.selection.empty) return;
      const id = threadsAt(editor.state, editor.view.posAtDOM(highlight, 0))[0];
      if (id === undefined) return;
      reveal(id);
      later(id);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.code !== 'KeyM') return;
      event.preventDefault();
      const next = draftFromSelection(editor.state);
      if (next !== null) {
        if (rights.write && !contentError) setComments({ composer: next, focusComposer: true });
        return;
      }
      const id = threadsAt(editor.state, editor.state.selection.from)[0];
      if (id === undefined) return;
      reveal(id);
      later(id, { focus: true });
    };
    dom.addEventListener('click', onClick);
    dom.addEventListener('keydown', onKeyDown);
    return () => {
      dom.removeEventListener('click', onClick);
      dom.removeEventListener('keydown', onKeyDown);
    };
  });

  const threadsShared: ThreadsShared = {
    ...shared,
    selected,
    onSelect: select,
    onLeave: () => {
      if (mode === 'card') onSelect(null);
      focusText(editor);
    },
  };
  // From the list beside the page: selecting a thread brings its text into view.
  const listShared: ThreadsShared = {
    ...threadsShared,
    onSelect: (id) => {
      select(id);
      highlightOf(editor.view.dom, id)?.scrollIntoView({ block: 'nearest' });
    },
  };
  const drafts = useUiStore((state) => state.comments.drafts);

  const composerNode =
    composer === null ? null : (
      <div className="comment-thread comment-new">
        <p className="comment-thread-quote">“{composer.quote}”</p>
        <CommentComposer
          label="Comment"
          draftKey="new"
          submitLabel="Comment"
          autoFocus={focusComposer}
          onFocusChange={(focused) => {
            setComments({ focusComposer: focused });
          }}
          onSubmit={(body) => {
            const id = postThread(comments, composer, body, userId);
            if (id === null) return false;
            // Where there is no margin, the panel stays open to show the new thread.
            setComments({
              composer: null,
              ...(listIsLayout || layout === 'phone' ? { panelOpen: true } : {}),
            });
            onSelect(id);
            revealed.current = id;
            focusThread.current = id;
            announce('Comment posted');
            return true;
          }}
          onCancel={() => {
            setComments({ composer: null });
            focusText(editor);
          }}
        />
      </div>
    );

  if (mode === 'margin') {
    const unresolved = arranged.open.length + arranged.detached.length + arranged.waiting.length;
    if (unresolved === 0 && composer === null) return null;
    return (
      <CommentsMargin
        editor={editor}
        arranged={arranged}
        composer={
          composer === null
            ? null
            : { at: () => draftPlacement(editor.state, composer), content: composerNode }
        }
        {...threadsShared}
      />
    );
  }
  if (mode === 'card') {
    const thread =
      composer === null ? arranged.open.find(({ id }) => id === placedSelected) : undefined;
    // Where its text is now, each time the card is placed: edits move it without a new render.
    const where = (): { from: number; to: number } | null => {
      if (composer !== null) return draftPlacement(editor.state, composer);
      const placement =
        thread === undefined ? undefined : threadPlacements(editor.state).get(thread.id);
      return placement?.status === 'placed' ? placement : null;
    };
    // The composer stays when its text is deleted, so what was written isn't lost.
    if (composer === null && where() === null) return null;
    const draftKey = composer !== null ? 'new' : `reply:${thread?.id ?? ''}`;
    return (
      <ThreadCard
        key={composer !== null ? 'composer' : thread?.id}
        editor={editor}
        at={where}
        holdsText={(drafts[draftKey] ?? '').trim() !== ''}
        onClose={(how) => {
          if (composer !== null) setComments({ composer: null });
          else onSelect(null);
          if (how === 'escape') focusText(editor);
        }}
      >
        {composerNode ??
          (thread !== undefined && (
            <CommentThread
              thread={thread}
              kind="placed"
              {...threadsShared}
              selected
              onSelect={() => undefined}
            />
          ))}
      </ThreadCard>
    );
  }
  if (mode === 'none') return null;
  return (
    <CommentsPanel
      variant={mode}
      arranged={arranged}
      composer={composerNode}
      returnFocusTo={buttonRef}
      only={single && layout === 'phone' ? placedSelected : null}
      onShowAll={() => {
        setComments({ panelOpen: true });
      }}
      onClose={() => {
        setComments({ panelOpen: false, composer: null });
        // On a phone the sheet is the thread: closing it is leaving the thread.
        if (layout === 'phone') onSelect(null);
      }}
      {...listShared}
    />
  );
});
