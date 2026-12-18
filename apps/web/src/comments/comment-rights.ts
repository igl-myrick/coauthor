import {
  mayChangeComment,
  mayResolveThread,
  type Comment,
  type Thread,
} from '@coauthor/editor/comments';
import type { Role, Uuid } from '@coauthor/shared';
import { mayWriteComments } from '../content/comment-access';
import type { ConnectionState } from '../content/connection-state';

/** What this person may do with the document's comments now. */
export type CommentRights = {
  /** Start threads and reply. */
  write: boolean;
  /** An editor or the owner. */
  isEditor: boolean;
  mayResolve: (thread: Thread) => boolean;
  /** Edit or delete. */
  mayChange: (comment: Comment) => boolean;
};

/** The one place the screen asks who may do what; the rules themselves are elsewhere. */
export function commentRights({
  role,
  trashed,
  userId,
  comments,
}: {
  role: Role | null;
  trashed: boolean;
  userId: Uuid;
  comments: { status: 'loading' | 'loaded' | 'failed'; connection: ConnectionState };
}): CommentRights {
  const write = mayWriteComments({
    role,
    trashed,
    loaded: comments.status === 'loaded',
    connection: comments.connection,
  });
  return rightsFor({ role, userId, write });
}

/** The rights of someone who may write comments now, or may not. */
export function rightsFor({
  role,
  userId,
  write,
}: {
  role: Role | null;
  userId: Uuid;
  write: boolean;
}): CommentRights {
  const isEditor = role === 'editor' || role === 'owner';
  return {
    write,
    isEditor,
    mayResolve: (thread) => write && mayResolveThread(thread, { id: userId, isEditor }),
    mayChange: (comment) => write && mayChangeComment(comment, userId),
  };
}
