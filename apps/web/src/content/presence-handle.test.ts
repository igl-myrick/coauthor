import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { createPresenceHandle, PRESENCE_GRACE_MS, type PresenceAwareness } from './presence-handle';

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.useRealTimers();
});

/** A provider's own awareness, as the connection hands it over; never connected. */
function providerAwareness(doc: Y.Doc): PresenceAwareness {
  const socket = new HocuspocusProviderWebsocket({ url: 'ws://127.0.0.1:1', autoConnect: false });
  const provider = new HocuspocusProvider({
    name: 'doc:test',
    document: doc,
    websocketProvider: socket,
  });
  cleanups.push(() => {
    provider.destroy();
    socket.destroy();
  });
  if (provider.awareness === null) throw new Error('no awareness');
  return provider.awareness;
}

/** A peer's state arriving, as `applyAwarenessUpdate` would apply it. */
function arrive(awareness: PresenceAwareness, clientId: number, state: Record<string, unknown>) {
  const added = !awareness.states.has(clientId);
  awareness.states.set(clientId, state);
  awareness.meta.set(clientId, { clock: 1, lastUpdated: Date.now() });
  awareness.emit('change', [
    { added: added ? [clientId] : [], updated: added ? [] : [clientId], removed: [] },
    'remote',
  ]);
}

/** A peer's state leaving. */
function leave(awareness: PresenceAwareness, clientId: number) {
  awareness.states.delete(clientId);
  awareness.emit('change', [{ added: [], updated: [], removed: [clientId] }, 'remote']);
}

const A = '0190a000-0000-7000-8000-00000000000a';
const B = '0190a000-0000-7000-8000-00000000000b';

test('a new awareness publishes above the old clock', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const first = providerAwareness(doc);
  handle.adopt(first);
  for (let i = 0; i < 5; i++) handle.setLocalStateField('cursor', { n: i });
  const published = first.meta.get(doc.clientID)?.clock ?? -1;

  handle.detach();
  const second = providerAwareness(doc);
  handle.adopt(second);
  expect(second.meta.get(doc.clientID)?.clock).toBeGreaterThan(published);
});

test('copies the local state to the next awareness', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  handle.adopt(providerAwareness(doc));
  handle.setLocalStateField('cursor', { anchor: 1 });
  handle.detach();
  const next = providerAwareness(doc);
  handle.adopt(next);
  expect(next.getLocalState()).toEqual({ cursor: { anchor: 1 } });
  expect(handle.getLocalState()).toEqual({ cursor: { anchor: 1 } });
});

test('local writes before any awareness are kept for the first one', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  handle.setLocalStateField('cursor', { anchor: 2 });
  const first = providerAwareness(doc);
  handle.adopt(first);
  expect(first.getLocalState()).toEqual({ cursor: { anchor: 2 } });
});

test('release with no provider', () => {
  const handle = createPresenceHandle({ doc: new Y.Doc() });
  expect(() => {
    handle.setLocalState(null);
  }).not.toThrow();
  expect(handle.getLocalState()).toBeNull();
});

test('getStates shows remote states, never this device’s own', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  handle.setLocalStateField('cursor', null);
  arrive(awareness, 7, { user: { id: B }, cursor: null });
  expect([...handle.getStates().keys()]).toEqual([7]);
});

test('getStates is stable between changes', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  arrive(awareness, 7, { user: { id: B }, cursor: null });
  const states = handle.getStates();
  expect(handle.getStates()).toBe(states);
  arrive(awareness, 8, { user: { id: A }, cursor: null });
  expect(handle.getStates()).not.toBe(states);
});

test('holds a user for PRESENCE_GRACE_MS after their state goes', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  const listener = vi.fn();
  handle.subscribe(listener);
  arrive(awareness, 7, { user: { id: B }, cursor: null });
  leave(awareness, 7);
  expect(handle.getStates().get(7)).toEqual({ user: { id: B }, cursor: null });
  vi.advanceTimersByTime(PRESENCE_GRACE_MS - 1);
  expect(handle.getStates().has(7)).toBe(true);
  listener.mockClear();
  vi.advanceTimersByTime(1);
  expect(handle.getStates().has(7)).toBe(false);
  expect(listener).toHaveBeenCalled();
});

test('drops the hold when the user comes back, under a new client ID too', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  arrive(awareness, 7, { user: { id: B }, cursor: null });
  leave(awareness, 7);
  arrive(awareness, 9, { user: { id: B }, cursor: null });
  expect([...handle.getStates().keys()]).toEqual([9]);
  vi.advanceTimersByTime(PRESENCE_GRACE_MS);
  expect([...handle.getStates().keys()]).toEqual([9]);
});

test('holds everyone through a recreated provider, and drops the hold when they come back', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const first = providerAwareness(doc);
  handle.adopt(first);
  arrive(first, 7, { user: { id: B }, cursor: { anchor: 1 } });
  handle.detach();
  expect(handle.getStates().has(7)).toBe(true);
  const second = providerAwareness(doc);
  handle.adopt(second);
  expect(handle.getStates().has(7)).toBe(true);
  arrive(second, 7, { user: { id: B }, cursor: { anchor: 2 } });
  vi.advanceTimersByTime(PRESENCE_GRACE_MS);
  expect(handle.getStates().get(7)).toEqual({ user: { id: B }, cursor: { anchor: 2 } });
});

test('a state without a user is shown while live but never held', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  arrive(awareness, 7, { cursor: null });
  expect(handle.getStates().has(7)).toBe(true);
  leave(awareness, 7);
  expect(handle.getStates().has(7)).toBe(false);
});

test('going offline forgets peers’ clocks, so their resent states are taken', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  handle.setLive(true);
  arrive(awareness, 7, { user: { id: B }, cursor: null });
  handle.setLive(false);
  expect(awareness.meta.has(7)).toBe(false);
  expect(awareness.meta.has(doc.clientID)).toBe(true);
});

test('going live publishes again, above the clock the server saw', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  handle.setLocalStateField('cursor', { anchor: 1 });
  handle.setLive(true);
  const before = awareness.meta.get(doc.clientID)?.clock ?? -1;
  handle.setLive(false);
  handle.setLive(true);
  expect(awareness.meta.get(doc.clientID)?.clock).toBeGreaterThan(before);
  expect(awareness.getLocalState()).toEqual({ cursor: { anchor: 1 } });
});

test('isLive follows setLive and detach', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const listener = vi.fn();
  handle.subscribe(listener);
  expect(handle.isLive()).toBe(false);
  handle.adopt(providerAwareness(doc));
  handle.setLive(true);
  expect(handle.isLive()).toBe(true);
  expect(listener).toHaveBeenCalled();
  handle.detach();
  expect(handle.isLive()).toBe(false);
});

test('a detached awareness no longer feeds the handle', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const first = providerAwareness(doc);
  handle.adopt(first);
  handle.detach();
  handle.adopt(providerAwareness(doc));
  arrive(first, 7, { user: { id: B }, cursor: null });
  expect(handle.getStates().has(7)).toBe(false);
});

test('clientId is the doc’s client ID', () => {
  const doc = new Y.Doc();
  expect(createPresenceHandle({ doc }).clientId).toBe(doc.clientID);
});

test('a field written after a null state still reaches the awareness', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  handle.setLocalState(null);
  handle.setLocalStateField('cursor', { anchor: 3 });
  expect(awareness.getLocalState()).toEqual({ cursor: { anchor: 3 } });
});

test('a change to this device’s own state alone notifies no one', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  arrive(awareness, 7, { user: { id: B }, cursor: null });
  const states = handle.getStates();
  const listener = vi.fn();
  handle.subscribe(listener);
  handle.setLocalStateField('cursor', { anchor: 4 });
  expect(listener).not.toHaveBeenCalled();
  expect(handle.getStates()).toBe(states);
});

// A presence client ID taken during a reconnect (task 1b): the server never relays a
// client's own state back at a newer clock, so a remote state under this device's own
// client ID means another connection took it.

test('moves to a fresh client ID when its own arrives from someone else', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  handle.setLocalStateField('cursor', { anchor: 5 });
  const listener = vi.fn();
  handle.subscribe(listener);

  arrive(awareness, doc.clientID, { user: { id: B }, cursor: null });

  expect(handle.clientId).not.toBe(doc.clientID);
  expect(awareness.clientID).toBe(handle.clientId);
  expect(awareness.getLocalState()).toEqual({ cursor: { anchor: 5 } });
  expect(handle.getLocalState()).toEqual({ cursor: { anchor: 5 } });
  // The taker is somebody else now: shown like anyone else.
  expect(handle.getStates().get(doc.clientID)).toEqual({ user: { id: B }, cursor: null });
  expect(handle.getStates().has(handle.clientId)).toBe(false);
  expect(listener).toHaveBeenCalled();
});

test('a moved client ID is used by every later awareness', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const first = providerAwareness(doc);
  handle.adopt(first);
  arrive(first, doc.clientID, { user: { id: B }, cursor: null });
  const moved = handle.clientId;

  handle.detach();
  const next = providerAwareness(doc);
  handle.adopt(next);
  expect(next.clientID).toBe(moved);
  expect(next.getStates().has(doc.clientID)).toBe(false);
  expect(next.getLocalState()).toEqual({});
});

test('a removal of its own client ID does not move it', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  awareness.emit('change', [{ added: [], updated: [], removed: [doc.clientID] }, 'remote']);
  expect(handle.clientId).toBe(doc.clientID);
});

test('going offline drops every remote state, the taken client ID’s too', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const awareness = providerAwareness(doc);
  handle.adopt(awareness);
  arrive(awareness, doc.clientID, { user: { id: B }, cursor: null });
  arrive(awareness, 7, { user: { id: A }, cursor: null });
  handle.setLive(true);
  handle.setLive(false);
  expect([...awareness.getStates().keys()]).toEqual([handle.clientId]);
  // The provider still sends the doc's client ID on connect, which needs a clock there; 0, so
  // the taker's resend is taken.
  expect(awareness.meta.get(doc.clientID)?.clock).toBe(0);
  expect([...awareness.meta.keys()].sort()).toEqual([handle.clientId, doc.clientID].sort());
});

test('after a move, every later awareness keeps a clock for the doc’s client ID', () => {
  const doc = new Y.Doc();
  const handle = createPresenceHandle({ doc });
  const first = providerAwareness(doc);
  handle.adopt(first);
  arrive(first, doc.clientID, { user: { id: B }, cursor: null });
  handle.detach();
  const next = providerAwareness(doc);
  handle.adopt(next);
  expect(next.getStates().has(doc.clientID)).toBe(false);
  expect(next.meta.get(doc.clientID)?.clock).toBe(0);
});
