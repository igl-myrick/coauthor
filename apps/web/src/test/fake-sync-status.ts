import type { Uuid } from '@coauthor/shared';
import type { SyncKind, SyncStatus } from '../sync/sync-rules';
import type { SyncStatusSource } from '../sync/sync-status';

/** A sync status for UI tests, which `set` changes. As the real one, it keeps `counted` while equal. */
export function fakeSyncStatus(): SyncStatusSource & {
  /** Starts as `{ kind: 'synced', counted: new Set() }`. */
  set(kind: SyncKind, counted?: readonly Uuid[]): void;
} {
  const listeners = new Set<() => void>();
  let snapshot: SyncStatus = { kind: 'synced', counted: new Set() };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    readNow: () => Promise.resolve(true),
    set(kind, counted = []) {
      const before = snapshot.counted;
      const same = before.size === counted.length && counted.every((id) => before.has(id));
      snapshot = { kind, counted: same ? before : new Set(counted) };
      for (const listener of [...listeners]) listener();
    },
  };
}
