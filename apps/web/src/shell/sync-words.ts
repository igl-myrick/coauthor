// The rail's words for how syncing stands (sync status design, §3).

import type { SyncKind } from '../sync/sync-rules';
import type { Status } from './use-shown-status';

export function documentsWaiting(count: number): string {
  return count === 1 ? '1 document waiting' : `${String(count)} documents waiting`;
}

/**
 * `count` is how many documents the status counts. Signed out has no words here: the rail shows
 * the sign-in notice instead.
 */
export function syncWords(kind: Exclude<SyncKind, 'signed-out'>, count: number): Status {
  const andWaiting = count === 0 ? '' : ` · ${documentsWaiting(count)}`;
  switch (kind) {
    case 'offline':
      return warning(`Offline${andWaiting || ' · changes saved on this device'}`);
    case 'not-syncing':
      return warning(`Not syncing${andWaiting}`);
    case 'unreachable':
      return warning(`Can't reach the server${andWaiting}`);
    case 'waiting':
      return warning(documentsWaiting(count));
    case 'syncing':
      return { text: 'Syncing…', tone: 'syncing' };
    case 'synced':
      return { text: 'All changes synced', tone: 'success' };
    case 'own-synced':
      return { text: 'Your changes are synced', tone: 'success' };
  }
}

function warning(text: string): Status {
  return { text, tone: 'warning' };
}
