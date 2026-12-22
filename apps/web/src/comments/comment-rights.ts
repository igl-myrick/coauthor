import {
  mayChangeComment,
  mayResolveThread,
  type Comment,
  type Thread,
} from '@coauthor/editor/comments';
import type { Role, Uuid } from '@coauthor/shared';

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

/** What someone with this role may do, given whether they may write comments now (`documentRules`). */
export function commentRights({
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
