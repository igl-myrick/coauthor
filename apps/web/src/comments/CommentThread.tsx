import { addReply, reopenThread, resolveThread, type Thread } from '@coauthor/editor/comments';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { useEffect, useRef, useState, type Ref } from 'react';
import { useUiStore } from '../ui-store';
import type * as Y from 'yjs';
import type { AvatarPerson } from '../people/Avatar';
import { CommentComposer } from './CommentComposer';
import { CommentItem } from './CommentItem';
import type { CommentRights } from './comment-rights';
import { isOwnEscape } from './own-escape';
import './CommentThread.css';

/**
 * A thread (comments design, "A thread"): an `article` named by its author and quote, its
 * comments, a reply field and Resolve or Reopen, each only for those allowed. Escape inside
 * goes back to the text; a click or focus inside selects it. The reply field is one line,
 * "Reply…", until clicked; Cancel or Escape closes it again (4.10f), and it stays open while it
 * holds text.
 */
export function CommentThread({
  thread,
  people,
  rights,
  comments,
  userId,
  selected,
  onSelect,
  onLeave,
  announce,
  kind,
  ref,
}: {
  thread: Thread;
  people: ReadonlyMap<string, AvatarPerson | null>;
  rights: CommentRights;
  comments: Y.Doc;
  userId: Uuid;
  selected: boolean;
  onSelect: () => void;
  onLeave: () => void;
  announce: (text: string) => void;
  /** Where it is: off the page, its quote shows. */
  kind: 'placed' | 'detached' | 'waiting' | 'resolved';
  ref?: Ref<HTMLElement>;
}) {
  const author = people.get(thread.createdBy);
  const authorName = author === null ? 'Unknown user' : (author?.displayName ?? '');
  const resolvable = rights.mayResolve(thread);
  const replyKey = `reply:${thread.id}`;
  // Only spaces is nothing written, as the card that holds the thread also counts it.
  const drafted = useUiStore((state) => (state.comments.drafts[replyKey] ?? '').trim() !== '');
  const [replying, setReplying] = useState(false);
  const replyButton = useRef<HTMLButtonElement>(null);
  // Closed or posted by this person: focus goes to the field that replaces the composer, once it
  // shows, so it stays in the thread (and Escape still leaves it).
  const refocus = useRef(false);
  const closeReply = () => {
    refocus.current = true;
    setReplying(false);
  };
  useEffect(() => {
    if (!refocus.current || replyButton.current === null) return;
    refocus.current = false;
    replyButton.current.focus();
  });

  return (
    <article
      ref={ref}
      className="comment-thread"
      tabIndex={-1}
      aria-label={`${authorName} on “${thread.quote}”`}
      data-thread-id={thread.id}
      {...(selected ? { 'data-selected': '' } : {})}
      onClick={onSelect}
      onFocus={onSelect}
      onKeyDown={(event) => {
        if (!isOwnEscape(event)) return;
        event.preventDefault();
        onLeave();
      }}
    >
      {kind !== 'placed' && <p className="comment-thread-quote">“{thread.quote}”</p>}
      {thread.comments.map((comment) => (
        <CommentItem
          key={comment.id}
          comment={comment}
          person={people.get(comment.authorId)}
          rights={rights}
          threadId={thread.id}
          comments={comments}
          announce={announce}
        />
      ))}
      {rights.write &&
        (replying || drafted ? (
          <CommentComposer
            label="Reply"
            placeholder="Reply…"
            draftKey={replyKey}
            submitLabel="Reply"
            autoFocus={replying}
            onSubmit={(body) => {
              const posted = addReply(comments, thread.id, {
                id: uuidv7(),
                authorId: userId,
                body,
              });
              if (posted) {
                announce('Reply posted');
                closeReply();
              }
              return posted;
            }}
            onCancel={closeReply}
          />
        ) : (
          <button
            ref={replyButton}
            type="button"
            className="btn btn-ghost btn-sm comment-thread-reply"
            onClick={() => {
              setReplying(true);
            }}
          >
            Reply…
          </button>
        ))}
      {resolvable && (
        <div className="comment-thread-actions">
          {thread.resolved === null ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                if (resolveThread(comments, thread.id, userId)) announce('Thread resolved');
              }}
            >
              Resolve
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                if (reopenThread(comments, thread.id)) announce('Thread reopened');
              }}
            >
              Reopen
            </button>
          )}
        </div>
      )}
    </article>
  );
}
