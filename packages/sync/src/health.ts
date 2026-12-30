// How syncing is going, and the messages tabs send each other about it (sync status design,
// §2). Only the tab that syncs knows; the others take its word.

/**
 * How syncing is going: `unknown` until something is heard, `working` after a sync that worked
 * (one failure since doesn't change it), `failing` after two failures in a row, and `paused`
 * when the server refused the session.
 */
export type SyncHealth = 'unknown' | 'working' | 'failing' | 'paused';

/** What workers on the same database send each other. */
export type WorkerMessage =
  /** To the one that syncs: "run, as if `syncNow` had been called on you". */
  | { type: 'sync-now' }
  /** From the one that syncs, to all the others. */
  | { type: 'health'; health: SyncHealth }
  /** To the one that syncs: "send `health`". */
  | { type: 'ask-health' };

/** As text, because older versions of the app, open in other tabs, know only this. */
const SYNC_NOW = 'sync-now';

/** Sends `message` to the workers in other tabs. A channel never delivers to its own sender. */
export function post(channel: BroadcastChannel | null, message: WorkerMessage): void {
  channel?.postMessage(message.type === 'sync-now' ? SYNC_NOW : message);
}

/** `null` for anything else: another version of the app may send what this one doesn't know. */
export function parseMessage(data: unknown): WorkerMessage | null {
  if (data === SYNC_NOW) return { type: 'sync-now' };
  if (typeof data !== 'object' || data === null || !('type' in data)) return null;
  if (data.type === 'ask-health') return { type: 'ask-health' };
  if (data.type === 'health' && 'health' in data && isHealth(data.health)) {
    return { type: 'health', health: data.health };
  }
  return null;
}

function isHealth(value: unknown): value is SyncHealth {
  return value === 'unknown' || value === 'working' || value === 'failing' || value === 'paused';
}
