import { threadsAt } from '@coauthor/editor/comments';
import type { Editor } from '@tiptap/react';
import { memo, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useLayout } from '../shell/layout';
import { useUiStore } from '../ui-store';
import type { ArrangedThreads } from './arrange-threads';
import { CommentComposer } from './CommentComposer';
import { CommentsMargin } from './CommentsMargin';
import { CommentsPanel } from './CommentsPanel';
import { draftFromSelection, draftPlace, postThread } from './start-comment';
import type { ThreadsShared } from './thread-shared';
import { useMarginRoom } from './use-margin-room';

type Shared = Omit<ThreadsShared, 'selected' | 'onSelect' | 'onLeave'>;

const threadElement = (id: string) =>
  document.querySelector<HTMLElement>(`article[data-thread-id="${CSS.escape(id)}"]`);

/**
 * Where the document's threads show (comments design, "Where threads show"): a margin beside
 * the page where the page area has room, else a side panel, or a sheet on phones, from the
 * header's Comments button. It also takes the page's part: a click on a highlight selects its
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

  const marginShows = layout === 'desktop' && room && !panelOpen;
  const listOpen = panelOpen || (composer !== null && !marginShows);
  const mode = marginShows ? 'margin' : !listOpen ? 'none' : layout === 'phone' ? 'sheet' : 'panel';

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
  /** Selects a thread from the page, opening the panel or sheet where there is no margin. */
  const reveal = (id: string) => {
    select(id);
    if (!marginShows) setComments({ panelOpen: true });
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
    else if (!marginShows) setComments({ panelOpen: true });
    scrollThread.current = selected;
  }, [
    selected,
    known,
    arranged.resolved,
    arranged.detached,
    arranged.waiting,
    marginShows,
    setComments,
  ]);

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
    if (next === undefined) editor.view.focus();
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
      editor.view.focus();
    },
  };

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
            setComments({ composer: null, ...(marginShows ? {} : { panelOpen: true }) });
            onSelect(id);
            revealed.current = id;
            focusThread.current = id;
            announce('Comment posted');
            return true;
          }}
          onCancel={() => {
            setComments({ composer: null });
            editor.view.focus();
          }}
        />
      </div>
    );

  if (mode === 'margin') {
    const unresolved = arranged.open.length + arranged.detached.length + arranged.waiting.length;
    if (unresolved === 0 && composer === null) return null;
    const place = composer === null ? null : draftPlace(editor.state, composer);
    return (
      <CommentsMargin
        editor={editor}
        arranged={arranged}
        composer={composerNode === null ? null : { from: place?.from ?? 0, content: composerNode }}
        {...threadsShared}
      />
    );
  }
  if (mode === 'none') return null;
  return (
    <CommentsPanel
      variant={mode}
      arranged={arranged}
      composer={composerNode}
      returnFocusTo={buttonRef}
      onClose={() => {
        setComments({ panelOpen: false, composer: null });
      }}
      {...threadsShared}
    />
  );
});
