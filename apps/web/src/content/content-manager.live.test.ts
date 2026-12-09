// The app-wide content manager against an in-process collab server and local Supabase.
import { HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { createCollabServer, type CollabServer } from '@coauthor/server';
import {
  createSignedInUser,
  seedDocument,
  seedGrant,
  serverDatabaseUrl,
  supabaseUrl,
} from '@coauthor/server/testing';
import { uuidv7 } from '@coauthor/shared';
import { createLocalDatabase } from '@coauthor/sync';
import type { Socket } from 'node:net';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import type { ConnectionState } from './connection-state';
import { createContentManager, type ContentLease, type ContentManager } from './content-manager';
import { createOutdatedStore } from './outdated-store';

type User = { id: string; token: string };

let owner: User;
let other: User;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  // Sign-ins are rate limited: two users for the whole file.
  owner = await createSignedInUser();
  other = await createSignedInUser();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** What the server saw: sockets open now, documents asked for, and who was admitted. */
type Watched = {
  port: number;
  openSockets: Set<Socket>;
  asked: string[];
  admitted: { documentName: string; userId: string }[];
  stop(): Promise<void>;
};

async function startServer(port = 0): Promise<Watched> {
  const server: CollabServer = createCollabServer({
    databaseUrl: serverDatabaseUrl,
    supabaseUrl,
    port,
    debounce: 0,
    maxDebounce: 0,
  });
  const watched: Omit<Watched, 'port'> = {
    openSockets: new Set(),
    asked: [],
    admitted: [],
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await server.destroy();
      // As when the process ends: destroying an in-process server leaves its sockets open.
      for (const socket of watched.openSockets) socket.destroy();
    },
  };
  let stopped = false;
  // Hooks run over the extension list as it is when they fire, so this one sees everything.
  server.hocuspocus.configuration.extensions.push({
    onUpgrade: ({ socket }: { socket: Socket }) => {
      watched.openSockets.add(socket);
      socket.once('close', () => watched.openSockets.delete(socket));
      return Promise.resolve();
    },
    onConnect: ({ documentName }: { documentName: string }) => {
      watched.asked.push(documentName);
      return Promise.resolve();
    },
    connected: ({
      documentName,
      context,
    }: {
      documentName: string;
      context: { userId: string };
    }) => {
      watched.admitted.push({ documentName, userId: context.userId });
      return Promise.resolve();
    },
  });
  const listening = await server.listen();
  cleanups.push(() => watched.stop());
  return { ...watched, port: listening.port };
}

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => items.delete(key),
    setItem: (key, value) => items.set(key, value),
  };
}

function managerFor(
  port: number,
  getToken: () => Promise<string | null>,
  options: { releaseGraceMs?: number } = {},
): ContentManager {
  const db = createLocalDatabase(`test-${uuidv7()}`);
  const manager = createContentManager({
    db,
    url: `ws://127.0.0.1:${port}`,
    getToken,
    outdated: createOutdatedStore({ storage: memoryStorage(), window: undefined }),
    retryDelays: [50, 100],
    ...options,
  });
  cleanups.push(async () => {
    manager.closeAll();
    await db.delete();
  });
  return manager;
}

const tokenOf = (user: User) => () => Promise.resolve(user.token);

/** Resolves with the first state that matches, or fails after `timeout` ms. */
function until(
  lease: ContentLease,
  matches: (state: ConnectionState) => boolean,
  timeout = 5000,
): Promise<ConnectionState> {
  return vi.waitFor(
    () => {
      const state = lease.getState();
      if (!matches(state)) throw new Error(`still ${JSON.stringify(state)}`);
      return state;
    },
    { timeout, interval: 10 },
  );
}

const isSynced = (state: ConnectionState) => state.kind === 'connected' && state.synced;
const isSettled = (state: ConnectionState) =>
  state.kind === 'connected' && state.synced && state.unsyncedChanges === 0;
const text = (lease: ContentLease) => lease.session.doc.getText('t').toJSON();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Opens `documentId` on a fresh device and resolves once it is synced with the server. */
async function openLive(manager: ContentManager, documentId: string, user: User) {
  const lease = manager.acquire(documentId, user.id);
  lease.setOnServer();
  manager.resume(user.id);
  await until(lease, isSynced);
  return lease;
}

/** What a fresh device reads from the server for `documentId`. */
async function serverText(port: number, documentId: string): Promise<string> {
  const lease = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  return text(lease);
}

test('two devices of one user converge through the server', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const a = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  const b = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);

  a.session.doc.getText('t').insert(0, 'from a ');
  b.session.doc.getText('t').insert(0, 'from b ');
  await vi.waitFor(() => {
    expect(text(a)).toContain('from a');
    expect(text(a)).toContain('from b');
    expect(text(b)).toBe(text(a));
  });
});

test('nothing connects before setOnServer, or before resume', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);

  const manager = managerFor(server.port, tokenOf(owner));
  const lease = manager.acquire(documentId, owner.id);
  const seen: string[] = [];
  lease.subscribe(() => seen.push(lease.getState().kind));
  manager.resume(owner.id);
  await lease.session.loaded;
  await sleep(300);
  expect(lease.getState()).toEqual({ kind: 'waiting' });

  // On the server, but no session known yet (the app is starting): waiting, not "Not
  // syncing". Once the session is known to have ended: paused.
  const unresumed = managerFor(server.port, tokenOf(owner));
  const pausedLease = unresumed.acquire(documentId, owner.id);
  expect(pausedLease.getState()).toEqual({ kind: 'waiting' });
  pausedLease.setOnServer();
  await pausedLease.session.loaded;
  await sleep(300);
  expect(pausedLease.getState()).toEqual({ kind: 'waiting' });
  const seenPaused: string[] = [];
  pausedLease.subscribe(() => seenPaused.push(pausedLease.getState().kind));
  unresumed.pause();
  expect(pausedLease.getState()).toEqual({ kind: 'paused' });
  expect(seenPaused).toEqual(['paused']);

  expect(seen).not.toContain('connecting');
  expect(server.openSockets.size).toBe(0);
  expect(server.asked).toEqual([]);

  lease.setOnServer();
  await until(lease, isSynced);
});

test('a second acquire shares the same doc', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(port, tokenOf(owner));
  const first = manager.acquire(documentId, owner.id);
  const second = manager.acquire(documentId, owner.id);
  expect(second.session.doc).toBe(first.session.doc);

  // Releasing one lease keeps the doc for the other.
  first.release();
  first.release();
  expect(second.session.doc.isDestroyed).toBe(false);
});

test('released with unsynced changes, a document stays open until they reach the server', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const lease = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);

  lease.session.doc.getText('t').insert(0, 'written just before closing');
  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(false);
  await vi.waitFor(() => {
    expect(lease.session.doc.isDestroyed).toBe(true);
  });
  expect(await serverText(port, documentId)).toContain('written just before closing');
});

test('released with nothing unsynced, a document closes at once', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(port, tokenOf(owner));
  const lease = await openLive(manager, documentId, owner);
  await until(lease, isSettled);

  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(true);

  // Never connected at all, it closes at once too.
  const waiting = manager.acquire(await seedDocument(owner.id), owner.id);
  waiting.release();
  expect(waiting.session.doc.isDestroyed).toBe(true);
});

test('acquired again while it lingers, a document is the same doc and stays open', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(port, tokenOf(owner), { releaseGraceMs: 200 });
  const lease = await openLive(manager, documentId, owner);

  lease.session.doc.getText('t').insert(0, 'kept');
  lease.release();
  const again = manager.acquire(documentId, owner.id);
  expect(again.session.doc).toBe(lease.session.doc);

  // Past both the sync and the grace period, it is still open.
  await until(again, isSettled);
  await sleep(400);
  expect(again.session.doc.isDestroyed).toBe(false);
  expect(again.getState()).toMatchObject({ kind: 'connected' });
});

test('pause keeps the doc; resume reconnects for the same user', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(server.port, tokenOf(owner));
  const lease = await openLive(manager, documentId, owner);

  const seen: string[] = [];
  lease.subscribe(() => seen.push(lease.getState().kind));
  manager.pause();
  expect(lease.getState()).toEqual({ kind: 'paused' });
  expect(seen).toContain('paused');
  expect(lease.session.doc.isDestroyed).toBe(false);
  lease.session.doc.getText('t').insert(0, 'while paused');

  manager.resume(owner.id);
  await until(lease, isSynced);
  expect(await serverText(server.port, documentId)).toContain('while paused');
});

test('resume for another user closes the first user’s documents and connects none of them', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  // The other user could open it: a connection with their token would be admitted.
  await seedGrant(documentId, other.id, 'editor');
  let token = owner.token;
  const manager = managerFor(server.port, () => Promise.resolve(token));
  const lease = await openLive(manager, documentId, owner);
  const notStarted = manager.acquire(await seedDocument(owner.id), owner.id);

  manager.pause();
  token = other.token;
  manager.resume(other.id);
  expect(lease.session.doc.isDestroyed).toBe(true);
  expect(notStarted.session.doc.isDestroyed).toBe(true);

  await sleep(300);
  expect(server.admitted.filter((a) => a.userId === other.id)).toEqual([]);
  // The old lease is spent: releasing it touches nothing.
  lease.release();

  // The new user's own documents connect.
  const theirs = await seedDocument(other.id);
  await openLive(manager, theirs, other);
});

// From Task 7 the document screen acquires as it mounts, before the session has a user:
// if the session that then signs in is someone else's, their token must not open it.
test('resume for another user closes documents acquired before any resume, and connects none', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  // The other user could open it: a connection with their token would be admitted.
  await seedGrant(documentId, other.id, 'editor');
  const manager = managerFor(server.port, tokenOf(other));
  const lease = manager.acquire(documentId, owner.id);
  lease.setOnServer();
  await lease.session.loaded;

  manager.resume(other.id);
  expect(lease.session.doc.isDestroyed).toBe(true);
  expect(lease.getState()).toEqual({ kind: 'paused' });

  await sleep(300);
  expect(server.asked).toEqual([]);
  expect(server.admitted).toEqual([]);
});

test('a document acquired for a user the manager is not resumed for waits for that user', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  let token = other.token;
  const manager = managerFor(server.port, () => Promise.resolve(token));
  manager.resume(other.id);
  const lease = manager.acquire(documentId, owner.id);
  lease.setOnServer();
  await lease.session.loaded;
  await sleep(300);
  expect(lease.getState()).toEqual({ kind: 'paused' });
  expect(server.asked).toEqual([]);

  token = owner.token;
  manager.resume(owner.id);
  await until(lease, isSynced);
  expect(server.admitted).toEqual([{ documentName: `doc:${documentId}`, userId: owner.id }]);
});

test('closeAll closes every doc and the socket', async () => {
  const server = await startServer();
  const manager = managerFor(server.port, tokenOf(owner));
  const a = await openLive(manager, await seedDocument(owner.id), owner);
  const b = await openLive(manager, await seedDocument(owner.id), owner);
  a.session.doc.getText('t').insert(0, 'unsynced');
  expect(server.openSockets.size).toBe(1);

  manager.closeAll();
  expect(a.session.doc.isDestroyed).toBe(true);
  expect(b.session.doc.isDestroyed).toBe(true);
  // A spent lease no longer reports the connection it had.
  expect(a.getState()).toEqual({ kind: 'paused' });
  expect(b.getState()).toEqual({ kind: 'paused' });
  await vi.waitFor(() => {
    expect(server.openSockets.size).toBe(0);
  });
});

test('a refused document stays refused across pause and resume', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(server.port, tokenOf(other));
  const lease = manager.acquire(documentId, other.id);
  lease.setOnServer();
  manager.resume(other.id);
  await until(lease, (s) => s.kind === 'refused');
  expect(server.asked).toHaveLength(1);

  manager.pause();
  manager.resume(other.id);
  await sleep(300);
  expect(server.asked).toHaveLength(1);
  expect(lease.getState()).toEqual({ kind: 'refused', reason: 'forbidden' });
});

test('without a token a document stays paused, and connects once there is one', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  let token: string | null = null;
  const manager = managerFor(server.port, () => Promise.resolve(token));
  const lease = manager.acquire(documentId, owner.id);
  lease.setOnServer();
  manager.resume(owner.id);
  await lease.session.loaded;
  await until(lease, (s) => s.kind === 'paused');

  // Longer than every retry delay: nothing was sent, and nothing is retried.
  await sleep(300);
  expect(server.asked).toEqual([]);
  expect(lease.getState()).toEqual({ kind: 'paused' });

  token = owner.token;
  manager.resume(owner.id);
  await until(lease, isSynced);
});

test('the last document closing, then another opening at once, connects', async () => {
  const server = await startServer();
  const manager = managerFor(server.port, tokenOf(owner));
  const first = await openLive(manager, await seedDocument(owner.id), owner);
  await until(first, isSettled);
  const second = await seedDocument(owner.id);

  // The socket starts closing here, and the next document must bring it back. The server
  // holds back the close until the next document has asked to connect, so the ask lands
  // while the socket still says it is connected.
  const [serverSide] = server.openSockets;
  serverSide?.pause();
  first.release();
  const lease = manager.acquire(second, owner.id);
  lease.setOnServer();
  await lease.session.loaded;
  await sleep(100);
  serverSide?.resume();
  await until(lease, isSynced);
  lease.session.doc.getText('t').insert(0, 'after the socket came back');
  await until(lease, isSettled);
  expect(await serverText(server.port, second)).toContain('after the socket came back');
});

test('what one user left queued offline never goes out on the next user’s connection', async () => {
  const first = await startServer();
  const port = first.port;
  let currentUser = owner;
  const manager = managerFor(port, () => Promise.resolve(currentUser.token));
  const ownersDoc = await seedDocument(owner.id);
  const lease = await openLive(manager, ownersDoc, owner);
  await until(lease, isSettled);

  // Offline: the edit waits in the socket's queue.
  await first.stop();
  await until(lease, (state) => state.kind === 'offline');
  lease.session.doc.getText('t').insert(0, 'queued offline');
  // The provider batches updates; let the batch reach the queue.
  await sleep(200);
  manager.closeAll();

  // What goes out from here on. A message starts with its routing key, which holds its
  // document's ID in plain text.
  const sent: string[] = [];
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own `this` below
  const sendThrough = HocuspocusProviderWebsocket.prototype.send;
  const send = vi.spyOn(HocuspocusProviderWebsocket.prototype, 'send').mockImplementation(function (
    this: HocuspocusProviderWebsocket,
    message: unknown,
  ) {
    if (message instanceof Uint8Array) sent.push(new TextDecoder('latin1').decode(message));
    sendThrough.call(this, message);
  });
  cleanups.push(() => {
    send.mockRestore();
  });

  // Another user signs in on this device, and the server comes back.
  currentUser = other;
  await startServer(port);
  const othersDoc = await seedDocument(other.id);
  manager.resume(other.id);
  const otherLease = manager.acquire(othersDoc, other.id);
  otherLease.setOnServer();
  await until(otherLease, isSynced);
  await sleep(300);
  expect(sent.some((message) => message.includes(othersDoc))).toBe(true);
  expect(sent.filter((message) => message.includes(ownersDoc))).toEqual([]);
});

test('a socket reconnect authenticates with a refreshed token', async () => {
  const first = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  let token = owner.token;
  const manager = managerFor(first.port, () => Promise.resolve(token));
  const lease = await openLive(manager, documentId, owner);
  expect(first.admitted).toEqual([{ documentName: `doc:${documentId}`, userId: owner.id }]);

  // A second valid token (another user's, so the server shows which one it got), then the
  // server restarts and the socket reconnects by itself. Real refreshes keep the same user.
  token = other.token;
  await first.stop();
  await until(lease, (s) => s.kind === 'offline');
  const second = await startServer(first.port);
  await until(lease, isSynced, 10_000);
  expect(second.admitted).toEqual([{ documentName: `doc:${documentId}`, userId: other.id }]);
});
