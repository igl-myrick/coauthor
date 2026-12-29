import {
  anchorFor,
  anchorIn,
  createThread,
  quoteOf,
  textRange,
  type Anchor,
} from '@coauthor/editor/comments';
import { uuidv7, type Uuid } from '@coauthor/shared';
import type { Editor } from '@tiptap/react';
import type * as Y from 'yjs';

/** The app depends on Tiptap, not on ProseMirror directly. */
type EditorState = Editor['state'];

/** What a new thread is about, taken when its composer opens. */
export type ThreadDraft = { anchor: Anchor; quote: string; quoteLength: number };

/** The selected text as a new thread's subject; null when it holds no text that can be named. */
export function draftFromSelection(state: EditorState): ThreadDraft | null {
  const range = textRange(state.doc, state.selection);
  if (range === null) return null;
  const anchor = anchorFor(state, range);
  if (anchor === null) return null;
  const quote = quoteOf(state.doc, range);
  return { anchor, quote, quoteLength: quote.length };
}

/**
 * Starts the thread, about the text named when the composer opened: if it was deleted meanwhile
 * the thread is detached, and what was written is kept. `state` is the open editor's now: the
 * document may have been reset since (refused edits design, §4). Its ID, or null if it was refused.
 */
export function postThread(
  comments: Y.Doc,
  state: EditorState,
  draft: ThreadDraft,
  body: string,
  authorId: Uuid,
): string | null {
  const id = uuidv7();
  const posted = createThread(comments, {
    id,
    commentId: uuidv7(),
    authorId,
    body,
    anchor: anchorIn(state, draft.anchor),
    quote: draft.quote,
  });
  return posted ? id : null;
}
