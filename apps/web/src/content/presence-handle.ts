// One open document's presence, as the editor and the header see it (presence design, 4.1b).
// The connection recreates its provider, and with it the provider's awareness, on every
// refusal, retry and pause; the handle outlives them all. It adopts each new awareness before
// that awareness publishes, raising its clock above the last one this device sent (so the
// server doesn't ignore it) and copying the local state across, and shows one stable view:
// the current awareness's remote states, plus anyone who left in the last few seconds, so a
// short drop doesn't make people flicker out and back.

import type { HocuspocusProvider } from '@hocuspocus/provider';
import type * as Y from 'yjs';

/** The awareness a provider creates (`y-protocols`' `Awareness`, not a dependency here). */
export type PresenceAwareness = NonNullable<HocuspocusProvider['awareness']>;

type State = Record<string, unknown>;

export const PRESENCE_GRACE_MS = 3000;

export type PresenceHandle = {
  /** This device's presence client ID. */
  readonly clientId: number;
  /** Remote states plus people held for the grace period; never this device's own. Stable between changes. */
  getStates(): ReadonlyMap<number, State>;
  /** Whether a provider is connected and authenticated. */
  isLive(): boolean;
  subscribe(listener: () => void): () => void;
  getLocalState(): State | null;
  /** Writes to the current awareness, and is kept for the next one. */
  setLocalState(state: State | null): void;
  setLocalStateField(field: string, value: unknown): void;
  /** For the connection: a new provider's awareness, before the provider attaches. */
  adopt(awareness: PresenceAwareness): void;
  /** For the connection: the current provider authenticated, or lost its socket. */
  setLive(live: boolean): void;
  /** For the connection: the current provider is about to be destroyed. */
  detach(): void;
  destroy(): void;
};

function userIdOf(state: State): string | null {
  const user = state.user;
  if (typeof user !== 'object' || user === null) return null;
  const id = (user as State).id;
  return typeof id === 'string' ? id : null;
}

export function createPresenceHandle(options: { doc: Y.Doc; graceMs?: number }): PresenceHandle {
  /** This device's presence client ID: the doc's, until another connection takes it. */
  let clientId = options.doc.clientID;
  const docClientId = options.doc.clientID;
  const graceMs = options.graceMs ?? PRESENCE_GRACE_MS;
  const listeners = new Set<() => void>();
  let current: PresenceAwareness | null = null;
  let local: State | null = {};
  /** The highest clock this device has published under `clientId`. */
  let lastClock = 0;
  let live = false;
  let destroyed = false;
  /** Remote states as last seen live, by client ID. */
  let lastLive = new Map<number, State>();
  /** People gone from the live states, kept until their timer ends. */
  const held = new Map<
    string,
    { states: Map<number, State>; timer: ReturnType<typeof setTimeout> }
  >();
  let snapshot: ReadonlyMap<number, State> = new Map();

  function remember(): void {
    const clock = current?.meta.get(clientId)?.clock;
    if (clock !== undefined && clock > lastClock) lastClock = clock;
  }

  function liveStates(): Map<number, State> {
    const states = new Map<number, State>();
    if (current === null) return states;
    for (const [id, state] of current.getStates()) {
      if (id !== clientId) states.set(id, state);
    }
    return states;
  }

  function release(userId: string): void {
    const hold = held.get(userId);
    if (hold === undefined) return;
    clearTimeout(hold.timer);
    held.delete(userId);
  }

  function recompute(): void {
    if (destroyed) return;
    const now = liveStates();
    const liveUsers = new Set<string>();
    for (const state of now.values()) {
      const userId = userIdOf(state);
      if (userId !== null) liveUsers.add(userId);
    }
    // Back, maybe under a new client ID: no longer held.
    for (const userId of liveUsers) release(userId);
    // Gone: held for the grace period, with every state they had.
    const gone = new Map<string, Map<number, State>>();
    for (const [id, state] of lastLive) {
      const userId = userIdOf(state);
      if (userId === null || liveUsers.has(userId) || held.has(userId)) continue;
      const states = gone.get(userId) ?? new Map<number, State>();
      states.set(id, state);
      gone.set(userId, states);
    }
    for (const [userId, states] of gone) {
      const timer = setTimeout(() => {
        held.delete(userId);
        publish();
      }, graceMs);
      held.set(userId, { states, timer });
    }
    lastLive = now;
    publish();
  }

  function publish(): void {
    const next = new Map<number, State>();
    for (const { states } of held.values()) for (const [id, state] of states) next.set(id, state);
    for (const [id, state] of lastLive) next.set(id, state);
    snapshot = next;
    for (const listener of listeners) listener();
  }

  /**
   * Another connection took this device's client ID (during a reconnect's gap): the server
   * never relays a client's own state back at a newer clock, so a remote state under it can
   * only be theirs. Move to a fresh client ID and publish there; the taker shows as anyone
   * else would.
   *
   * The provider keeps using the doc's client ID: `startSync` announces it on connect (so it
   * keeps a clock here, see `adopt`), `onClose` removes every state but it, this device's moved
   * one included (`setLive(true)` publishes it again), and page hide and `destroy` null it,
   * which the server drops while the taker owns it. This device's moved state then leaves
   * only when the server sees the socket close.
   */
  function move(awareness: PresenceAwareness): void {
    const taken = clientId;
    let fresh = taken;
    while (fresh === taken || awareness.states.has(fresh)) {
      fresh = crypto.getRandomValues(new Uint32Array(1))[0] ?? taken;
    }
    clientId = fresh;
    lastClock = 0;
    awareness.clientID = fresh;
    awareness.meta.set(fresh, { clock: 0, lastUpdated: Date.now() });
    awareness.setLocalState(local);
    remember();
    recompute();
  }

  type Changes = { added: number[]; updated: number[]; removed: number[] };

  const onChange = ({ added, updated, removed }: Changes, origin: unknown) => {
    if (current === null) return;
    const written = [...added, ...updated];
    if (origin !== 'local' && written.includes(clientId) && current.states.has(clientId)) {
      move(current);
      return;
    }
    remember();
    // This device's own state is nobody's business here: only others' changes notify.
    if ([...written, ...removed].some((id) => id !== clientId)) recompute();
  };

  function detach(): void {
    if (current === null) return;
    remember();
    current.off('change', onChange);
    current = null;
    live = false;
    recompute();
  }

  return {
    get clientId() {
      return clientId;
    },
    getStates: () => snapshot,
    isLive: () => live,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getLocalState: () => local,
    setLocalState(state) {
      local = state;
      current?.setLocalState(state);
      remember();
    },
    setLocalStateField(field, value) {
      local = { ...(local ?? {}), [field]: value };
      // The whole state: after a null state, the awareness ignores a single field.
      current?.setLocalState(local);
      remember();
    },
    adopt(awareness) {
      if (destroyed) return;
      detach();
      remember();
      // A client ID moved off the doc's (`move`) stays moved in every later awareness.
      if (awareness.clientID !== clientId) {
        awareness.states.delete(awareness.clientID);
        // Not deleted: the provider announces the doc's client ID on connect and needs a clock
        // there. 0, so whatever the server sends for it is taken.
        awareness.meta.set(awareness.clientID, { clock: 0, lastUpdated: Date.now() });
        awareness.clientID = clientId;
      }
      // The awareness's own `{}` went out at nothing yet; what it publishes next is above
      // anything this device sent before. Always published, so the clock is never 0, which
      // a peer that already saw this client ID would ignore.
      const own = awareness.meta.get(clientId)?.clock ?? 0;
      // +1: destroying the old provider publishes its null state one above the last clock.
      awareness.meta.set(clientId, {
        clock: Math.max(own, lastClock + 1),
        lastUpdated: Date.now(),
      });
      current = awareness;
      awareness.setLocalState(local);
      remember();
      awareness.on('change', onChange);
      recompute();
    },
    setLive(next) {
      if (destroyed) return;
      let dropped = false;
      if (!next && current !== null) {
        dropped = true;
        // The provider removes peers' states on close but keeps their clocks, so the
        // server's resend at the same clock would be ignored until their next renewal. It
        // also skips the doc's client ID, which after a move is the taker's: drop it all.
        for (const id of [...current.meta.keys()]) {
          if (id === clientId) continue;
          // The doc's client ID keeps a clock after a move (see `adopt`), at 0.
          if (id === docClientId) current.meta.set(id, { clock: 0, lastUpdated: Date.now() });
          else current.meta.delete(id);
        }
        for (const id of [...current.states.keys()]) if (id !== clientId) current.states.delete(id);
      }
      if (live === next) {
        if (dropped) recompute();
        return;
      }
      live = next;
      // After a dropped socket the same provider resends its state at the clock the server
      // already has, which the server ignores: publish again, one above it.
      if (next && current !== null) {
        current.setLocalState(local);
        remember();
      }
      if (dropped) recompute();
      else publish();
    },
    detach,
    destroy() {
      if (destroyed) return;
      detach();
      destroyed = true;
      for (const userId of [...held.keys()]) release(userId);
      listeners.clear();
    },
  };
}
