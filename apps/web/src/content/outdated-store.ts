// Whether this app is too old to edit (ADR 0004): the server's content schema is newer than
// the one this app was built with. Remembered on this device, not per user, so it holds
// offline and after restarts until the app updates. It stores the highest server version
// seen, so an updated app (whose CONTENT_SCHEMA_VERSION has caught up) is unlocked with
// nothing to clean up.

import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import type { OutdatedSchemaMessage } from '@coauthor/shared';
import { createStore, useStore, type StoreApi } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export const OUTDATED_STORAGE_KEY = 'coauthor:outdated';

export type OutdatedState = {
  /** The highest content schema version a server has reported; `null` if none has. */
  serverVersion: number | null;
};

export type OutdatedStore = StoreApi<OutdatedState> & {
  /** Records a server's version, from its `outdated_schema` message. Never lowers it. */
  report(serverVersion: number): void;
  /** True while this app's schema version is lower than a server's. */
  isOutdated(): boolean;
};

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function createOutdatedStore(
  options: {
    storage?: Storage;
    schemaVersion?: number;
    /** Where another tab's change is announced (`storage` events); none outside a browser. */
    window?: Pick<Window, 'addEventListener'> | undefined;
  } = {},
): OutdatedStore {
  const schemaVersion = options.schemaVersion ?? CONTENT_SCHEMA_VERSION;
  const storage = options.storage ?? globalThis.localStorage;
  const target = 'window' in options ? options.window : globalThis.window;

  const store = createStore<OutdatedState>()(
    persist((): OutdatedState => ({ serverVersion: null }), {
      name: OUTDATED_STORAGE_KEY,
      storage: createJSONStorage(() => storage),
      // Stored data is untrusted: keep only a valid version.
      merge: (persisted, current) => {
        const stored: unknown =
          typeof persisted === 'object' && persisted !== null && 'serverVersion' in persisted
            ? persisted.serverVersion
            : null;
        return { ...current, serverVersion: isVersion(stored) ? stored : null };
      },
    }),
  );

  // Another tab learned it is outdated: every editor here locks too.
  target?.addEventListener('storage', (event) => {
    if (event.key === OUTDATED_STORAGE_KEY) void store.persist.rehydrate();
  });

  return Object.assign(store, {
    report(serverVersion: number) {
      const current = store.getState().serverVersion;
      if (current === null || serverVersion > current) store.setState({ serverVersion });
    },
    isOutdated() {
      const { serverVersion } = store.getState();
      return serverVersion !== null && schemaVersion < serverVersion;
    },
  });
}

/** True while the app is outdated; re-renders when that changes. */
export function useIsOutdated(store: OutdatedStore): boolean {
  useStore(store, (state) => state.serverVersion);
  return store.isOutdated();
}

/**
 * The server's version from its `{"type":"outdated_schema","serverVersion":N}` stateless
 * message, or `null` for anything else. Never throws: a stray message must not lock the app.
 */
export function parseOutdatedMessage(payload: string): number | null {
  let message: unknown;
  try {
    message = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof message !== 'object' || message === null) return null;
  const type: OutdatedSchemaMessage['type'] = 'outdated_schema';
  if (!('type' in message) || message.type !== type) return null;
  const version = 'serverVersion' in message ? message.serverVersion : undefined;
  return isVersion(version) ? version : null;
}
