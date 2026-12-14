// Whether leaving could lose edits (managing collaborators design, "Leave confirmation").

import type { Role } from '@coauthor/shared';
import type { ConnectionState } from '../content/connection-state';

/**
 * Whether the Leave confirmation warns: only for an editor, whose content edits may not have
 * reached the server. The device is sure only while connected, synced, with nothing
 * unsynced; offline it can't count anything, and without a visible connection (`null`) it
 * can't tell. Viewers' and commenters' content writes are refused anyway. Pending metadata
 * never counts: leaving keeps the outbox, which pushes it before `grant.leave`.
 */
export function leaveMayLoseEdits(role: Role, state: ConnectionState | null): boolean {
  if (role !== 'editor') return false;
  return !(state?.kind === 'connected' && state.synced && state.unsyncedChanges === 0);
}
