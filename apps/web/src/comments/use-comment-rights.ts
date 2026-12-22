import type { Role, Uuid } from '@coauthor/shared';
import { useMemo } from 'react';
import { commentRights, type CommentRights } from './comment-rights';

/**
 * `commentRights`, the same object while they stay the same: the connection changes on every edit
 * (its count of unsynced changes), and new rights would re-render every thread on each keystroke.
 */
export function useCommentRights({
  role,
  userId,
  write,
}: {
  role: Role | null;
  userId: Uuid;
  write: boolean;
}): CommentRights {
  return useMemo(() => commentRights({ role, userId, write }), [role, userId, write]);
}
