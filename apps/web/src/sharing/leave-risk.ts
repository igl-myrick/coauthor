// Whether leaving could lose edits (managing collaborators design, "Leave confirmation";
// comments design, "Syncing").

import type { Role } from '@coauthor/shared';
import type { ConnectionState } from '../content/connection-state';

/**
 * Whether the Leave confirmation warns: for an editor, whose edits or comments may not have
 * reached the server, and for a commenter, whose comments may not. The device is sure only while
 * connected, synced, with nothing unsynced; offline it can't count anything, and without a
 * visible connection (`null`) it can't tell. What a role can't write is refused anyway. Pending
 * metadata never counts: leaving keeps the outbox, which pushes it before `grant.leave`.
 */
export function leaveMayLoseEdits(
  role: Role,
  content: ConnectionState | null,
  comments: ConnectionState | null,
): boolean {
  if (role === 'commenter') return !isIn(comments);
  return role === 'editor' && !(isIn(content) && isIn(comments));
}

/** Everything written to the doc here has reached the server. */
function isIn(state: ConnectionState | null): boolean {
  return state?.kind === 'connected' && state.synced && state.unsyncedChanges === 0;
}
