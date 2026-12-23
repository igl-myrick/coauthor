import type { Draft, HighlightView } from '@coauthor/editor/comments';
import type { Role, Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import type { Editor } from '@tiptap/react';
import { useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import type * as Y from 'yjs';
import type { ConnectionState } from '../content/connection-state';
import type { CommentsState } from '../editor/use-content-lease';
import { useUiStore } from '../ui-store';
import { arrangeThreads } from './arrange-threads';
import { CommentsArea } from './CommentsArea';
import { CommentsButton } from './CommentsButton';
import { LostNotice } from './LostNotice';
import { draftFromSelection } from './start-comment';
import { useCommentPeople } from './use-comment-people';
import { useCommentRights } from './use-comment-rights';
import { useLostNotice } from './use-lost-notice';
import { usePlacements } from './use-placements';
import { useThreads } from './use-threads';

/** The document's comments, as the parts of the screen that show them. */
export type DocumentComments = {
  /** For the header: how many threads are unresolved, and the panel. */
  button: ReactNode;
  /** For the toolbar: starts a comment on the selection; null for those who may not comment. */
  toolbar: { onComment: () => void; blocked: boolean } | null;
  /** For the page: what it tracks and highlights in the text. */
  page: { comments?: Y.Doc; highlights?: HighlightView; draft?: Draft | null };
  /** Beside the page: the threads. */
  threads: ReactNode;
  /** At the bottom of the screen: this person's edit moved a thread to Lost. */
  notice: ReactNode;
};

/**
 * The open document's comments (comments design, 4.10c and 4.10f). The screen says who may do
 * what and where the parts go; everything between the comments doc and those parts is here.
 */
export function useDocumentComments({
  db,
  userId,
  role,
  comments,
  editor,
  contentError,
  mayWrite,
  mayEditText,
  selected,
  onSelect,
  pageArea,
  announce,
}: {
  db: LocalDatabase;
  userId: Uuid;
  role: Role | null;
  comments: CommentsState & { connection: ConnectionState };
  /** Null until the content shows. */
  editor: Editor | null;
  /** Content this app can't read: positions can't be trusted. */
  contentError: boolean;
  mayWrite: boolean;
  mayEditText: boolean;
  /** The selected thread, `?comment=`. */
  selected: string | null;
  onSelect: (threadId: string | null) => void;
  /** Its width decides whether the margin fits. */
  pageArea: RefObject<HTMLElement | null>;
  announce: (text: string) => void;
}): DocumentComments {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelOpen = useUiStore((state) => state.comments.panelOpen);
  const composer = useUiStore((state) => state.comments.composer);
  const setComments = useUiStore((state) => state.setComments);
  const resetComments = useUiStore((state) => state.resetComments);
  // Unposted text goes with the document (comments design, "A thread").
  useEffect(() => resetComments, [resetComments]);

  const loaded = comments.status === 'loaded' ? comments.doc : null;
  // Only someone who can change the text can detach threads by editing it (4.10f).
  const showsNotice = mayEditText && loaded !== null;
  const lostNotice = useLostNotice(showsNotice ? editor : null, loaded);
  const threads = useThreads(loaded);
  const placements = usePlacements(editor);
  const arranged = useMemo(
    () => arrangeThreads({ threads, placements, contentError }),
    [threads, placements, contentError],
  );
  const authors = useMemo(
    () => threads.flatMap((thread) => thread.comments.map(({ authorId }) => authorId)),
    [threads],
  );
  const people = useCommentPeople(db, authors);
  const rights = useCommentRights({ role, userId, write: mayWrite });
  const highlights = useMemo<HighlightView>(
    () => ({
      // After a content error positions can't be trusted: no highlights (comments design).
      shown: new Set(contentError ? [] : arranged.open.map(({ id }) => id)),
      selected,
    }),
    [contentError, arranged.open, selected],
  );

  // A thread that isn't here is dropped from the URL, but only once comments have synced: until
  // then it may still be on its way.
  const synced =
    loaded !== null && comments.connection.kind === 'connected' && comments.connection.synced;
  const selectedMissing = selected !== null && !threads.some(({ id }) => id === selected);
  useEffect(() => {
    if (synced && selectedMissing) onSelect(null);
  }, [synced, selectedMissing, onSelect]);

  const startComment = () => {
    if (editor === null) return;
    const draft = draftFromSelection(editor.state);
    if (draft !== null) setComments({ composer: draft, focusComposer: true });
  };

  return {
    button: loaded !== null && (
      <CommentsButton
        ref={buttonRef}
        count={arranged.open.length + arranged.detached.length + arranged.waiting.length}
        open={panelOpen}
        onToggle={() => {
          setComments({ panelOpen: !panelOpen });
        }}
      />
    ),
    toolbar: rights.write ? { onComment: startComment, blocked: contentError } : null,
    page: comments.doc === null ? {} : { comments: comments.doc, highlights, draft: composer },
    threads: loaded !== null && editor !== null && (
      <CommentsArea
        editor={editor}
        arranged={arranged}
        selected={selected}
        onSelect={onSelect}
        contentError={contentError}
        pageArea={pageArea}
        buttonRef={buttonRef}
        people={people}
        rights={rights}
        comments={loaded}
        userId={userId}
        announce={announce}
      />
    ),
    notice: showsNotice && <LostNotice notice={lostNotice} />,
  };
}
