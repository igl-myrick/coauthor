import type { Role } from '@coauthor/shared';
import type { ConnectionState } from '../content/connection-state';

/** What the document menu's Make a copy shows (copies design, "When Make a copy is enabled"). */
export type CopyAvailability =
  { kind: 'hidden' } | { kind: 'ready' } | { kind: 'busy' } | { kind: 'blocked'; reason: string };

/**
 * Whether Make a copy can work now, and if not, the first reason why. `allowCopies` is the
 * local row's, which can be stale: the server's answer decides when the copy is made.
 */
export function copyAvailability(input: {
  trashed: boolean;
  createRejected: boolean;
  appOutdated: boolean;
  contentError: boolean;
  online: boolean;
  connection: ConnectionState;
  allowCopies: boolean;
  role: Role | null;
  copying: boolean;
  /** The open content has loaded: there is something to copy. */
  loaded: boolean;
}): CopyAvailability {
  // Nothing to copy yet, or not live on the server, so `authorize_copy` can't pass. A refusal's
  // own banner says why.
  if (!input.loaded || input.trashed || input.createRejected) return { kind: 'hidden' };
  if (input.connection.kind === 'refused') return { kind: 'hidden' };
  // Content this app can't read in full would be copied with parts missing (ADR 0004).
  if (input.appOutdated || input.contentError) {
    return { kind: 'blocked', reason: 'Update the app to make a copy' };
  }
  const { connection } = input;
  if (connection.kind === 'paused') {
    return { kind: 'blocked', reason: 'Sign in again to make a copy' };
  }
  if (!input.online || connection.kind !== 'connected' || !connection.synced) {
    return { kind: 'blocked', reason: 'You need to be online to make a copy' };
  }
  if (!input.allowCopies && input.role !== 'owner') {
    return { kind: 'blocked', reason: 'The owner has turned off copying' };
  }
  return input.copying ? { kind: 'busy' } : { kind: 'ready' };
}
