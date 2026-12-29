// How the app says syncing stands (sync status design, §1 and §3): plain rules over what
// `sync-status.ts` gathers.

import type { DocumentKind, Uuid } from '@coauthor/shared';
import type { SyncHealth, WaitingDocument } from '@coauthor/sync';
import type { ConnectionState } from '../content/connection-state';
import type { OpenDocument } from '../content/content-manager';

export type SyncKind =
  | 'signed-out' // no session
  | 'offline'
  | 'not-syncing'
  | 'unreachable'
  | 'waiting' // something is stuck
  | 'syncing'
  | 'synced'
  | 'own-synced'; // nothing waits, but how syncing goes isn't known

/** `counted` is the documents the status counts: the ones it puts a number on, and lists mark. */
export type SyncStatus = { kind: SyncKind; counted: ReadonlySet<Uuid> };

/**
 * Whether a document the database says is waiting really is. The record of what the server has
 * lags a few seconds behind the last keystroke, so where only text waits, the connections of a
 * document open in this tab know better: `in` when the server has it all, `disconnected` when
 * they say themselves that it can't get there now.
 */
export function judge(
  waiting: WaitingDocument,
  open: OpenDocument | undefined,
): 'in' | 'disconnected' | 'waiting' {
  if (open === undefined || waiting.mutationIds.length > 0) return 'waiting';
  // A failed save doesn't say which of the two it was in.
  const kinds: readonly DocumentKind[] = waiting.unsaved
    ? ['content', 'comments']
    : waiting.content.map(({ kind }) => kind);
  const connections = kinds.map((kind) => open[kind]);
  if (connections.some(({ kind }) => kind === 'offline' || kind === 'unavailable')) {
    return 'disconnected';
  }
  return connections.every(hasSentAll) ? 'in' : 'waiting';
}

/** A read-only connection sends nothing, so what waits there isn't on the server. */
function hasSentAll(state: ConnectionState): boolean {
  return (
    state.kind === 'connected' && !state.readOnly && state.synced && state.unsyncedChanges === 0
  );
}

/** What the app says: the first that applies. */
export function syncStatus({
  hasSession,
  online,
  health,
  waiting,
  stuck,
  starting,
}: {
  /** `null` until the first auth event says, which is no reason to warn. */
  hasSession: boolean | null;
  online: boolean;
  /** `'none'`: no worker. */
  health: SyncHealth | 'none';
  /** `null` until the first read. */
  waiting: ReadonlySet<Uuid> | null;
  stuck: ReadonlySet<Uuid>;
  /** The app opened less than 30 seconds ago. */
  starting: boolean;
}): SyncStatus {
  // While nothing can sync, every waiting document counts, however short its wait.
  const all = waiting ?? NONE;
  if (hasSession === false) return { kind: 'signed-out', counted: all };
  if (!online) return { kind: 'offline', counted: all };
  if (health === 'paused' || health === 'none') return { kind: 'not-syncing', counted: all };
  if (health === 'failing') return { kind: 'unreachable', counted: all };
  if (stuck.size > 0) return { kind: 'waiting', counted: stuck };
  if (waiting === null || waiting.size > 0 || (health === 'unknown' && starting)) {
    return { kind: 'syncing', counted: NONE };
  }
  return { kind: health === 'working' ? 'synced' : 'own-synced', counted: NONE };
}

const NONE: ReadonlySet<Uuid> = new Set();
