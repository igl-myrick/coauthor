import { deleteComment, editComment, type Comment } from '@coauthor/editor/comments';
import { Ellipsis } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type * as Y from 'yjs';
import { Avatar, type AvatarPerson } from '../people/Avatar';
import { ConfirmDialog } from '../sharing/ConfirmDialog';
import { Menu } from '../shell/Menu';
import { useUiStore } from '../ui-store';
import { CommentComposer } from './CommentComposer';
import type { CommentRights } from './comment-rights';
import { timeAgo } from './time-ago';
import './CommentThread.css';

/**
 * One comment in a thread (comments design, "A thread"): its author, when, "Edited", and its
 * text with line breaks kept; "Comment deleted" once deleted. Its author may edit it, which
 * swaps the text for a composer, and delete it, after a confirmation.
 */
export function CommentItem({
  comment,
  person,
  rights,
  threadId,
  comments,
  announce,
}: {
  comment: Comment;
  /** `null` is Unknown user; `undefined` while the profile is read. */
  person: AvatarPerson | null | undefined;
  rights: CommentRights;
  threadId: string;
  comments: Y.Doc;
  announce: (text: string) => void;
}) {
  const editKey = `edit:${comment.id}`;
  const editing = useUiStore((state) => state.comments.drafts[editKey] !== undefined);
  const setDraft = useUiStore((state) => state.setDraft);
  const [confirming, setConfirming] = useState(false);
  const name = person === null ? 'Unknown user' : (person?.displayName ?? '');
  const changeable = rights.mayChange(comment);
  const menuButton = useRef<HTMLButtonElement>(null);
  // An edit saved or cancelled takes the composer away, and focus with it: focus goes back to the
  // button the edit was opened from, once it shows again.
  const refocus = useRef(false);
  useEffect(() => {
    if (editing || !refocus.current) return;
    refocus.current = false;
    menuButton.current?.focus();
  }, [editing]);

  return (
    <div className="comment-item">
      <div className="comment-item-header">
        <Avatar person={person ?? null} size="small" />
        <span className="comment-item-author">{name}</span>
        <time className="comment-item-time" dateTime={comment.createdAt}>
          {timeAgo(comment.createdAt, new Date())}
        </time>
        {comment.editedAt !== null && !comment.deleted && (
          <span className="comment-item-edited">Edited</span>
        )}
        {changeable && !editing && (
          <Menu
            label="Comment actions"
            buttonRef={menuButton}
            buttonLabel="More for this comment"
            buttonTitle="More for this comment"
            buttonClassName="btn btn-ghost btn-icon btn-sm comment-item-menu"
            button={<Ellipsis size={16} aria-hidden />}
            placement="auto"
            entries={[
              {
                kind: 'item',
                label: 'Edit',
                onSelect: () => {
                  setDraft(editKey, comment.body);
                },
              },
              {
                kind: 'item',
                label: 'Delete',
                tone: 'danger',
                onSelect: () => {
                  setConfirming(true);
                },
              },
            ]}
          />
        )}
      </div>
      {comment.deleted ? (
        <p className="comment-item-body comment-item-deleted">Comment deleted</p>
      ) : editing ? (
        <CommentComposer
          label="Edit comment"
          draftKey={editKey}
          submitLabel="Save"
          autoFocus
          onSubmit={(body) => {
            const saved = editComment(comments, threadId, comment.id, body);
            if (saved) {
              announce('Comment edited');
              refocus.current = true;
            }
            return saved;
          }}
          onCancel={() => {
            refocus.current = true;
          }}
        />
      ) : (
        <p className="comment-item-body">{comment.body}</p>
      )}
      {confirming && (
        <ConfirmDialog
          title="Delete this comment?"
          body="It can't be brought back."
          confirmLabel="Delete"
          tone="danger"
          onConfirm={() => {
            setConfirming(false);
            if (deleteComment(comments, threadId, comment.id)) announce('Comment deleted');
          }}
          onCancel={() => {
            setConfirming(false);
          }}
        />
      )}
    </div>
  );
}
