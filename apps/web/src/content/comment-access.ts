import type { Role } from '@coauthor/shared';
import type { ConnectionState } from './connection-state';

/**
 * Whether this person may write comments now (comments design). The server's answer about the
 * comments doc is final; until it has one, as when offline, the role on this device decides.
 * The app being outdated doesn't matter: the server takes its comments.
 */
export function mayWriteComments({
  role,
  trashed,
  loaded,
  connection,
}: {
  role: Role | null;
  trashed: boolean;
  /** The comments stored on this device are in the doc. */
  loaded: boolean;
  /** The comments'. */
  connection: ConnectionState;
}): boolean {
  if (role === null || role === 'viewer' || trashed || !loaded) return false;
  return connection.kind !== 'refused' && !(connection.kind === 'connected' && connection.readOnly);
}
