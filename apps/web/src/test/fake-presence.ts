// A presence source whose remote states a test sets, for editors and avatars.
import type { PresenceSource } from '@coauthor/editor';

type State = Record<string, unknown>;

export type FakePresence = PresenceSource & {
  /** Replaces the remote states and notifies subscribers. */
  put(next: Map<number, State>): void;
  isLive(): boolean;
  /** Connects or disconnects, and notifies subscribers. */
  setLive(live: boolean): void;
};

export function fakePresence(clientId = 1): FakePresence {
  const listeners = new Set<() => void>();
  let states: ReadonlyMap<number, State> = new Map();
  let local: State | null = {};
  let live = true;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    clientId,
    getStates: () => states,
    getLocalState: () => local,
    setLocalState(state) {
      local = state;
    },
    setLocalStateField(field, value) {
      local = { ...(local ?? {}), [field]: value };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    put(next) {
      states = next;
      notify();
    },
    isLive: () => live,
    setLive(next) {
      live = next;
      notify();
    },
  };
}
