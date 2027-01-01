// The app-wide content manager against an in-process collab server and local Supabase.
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { CONTENT_FIELD, decodeCopy, editorExtensions, readSessionUsers } from '@coauthor/editor';
import { createThread, placeThread, readThreads, type Anchor } from '@coauthor/editor/comments';
import {
  clearPersistence,
  contentStamp,
  replaceContent,
  saveBase,
  saveContent,
  waitingContent,
} from '@coauthor/editor/persistence';
import { createCollabServer, type CollabServer } from '@coauthor/server';
import {
  createSignedInUser,
  seedDocument,
  restoreDocument,
  revokeGrant,
  seedGrant,
  serverDatabaseUrl,
  setGrantRole,
  supabaseUrl,
  trashDocument,
} from '@coauthor/server/testing';
import { uuidv7, type Role } from '@coauthor/shared';
import {
  bindUser,
  clearLocalData,
  createLocalDatabase,
  leaveDocument,
  type LocalDatabase,
} from '@coauthor/sync';
import { Editor } from '@tiptap/react';
import type { Socket } from 'node:net';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import type { ConnectionState } from './connection-state';
import type { AskDelays } from './content-connection';
import { startBackgroundUpload } from './background-upload';
import { createContentManager, type ContentLease, type ContentManager } from './content-manager';
import { putDocument, putGrant } from '../test/seed';
import { createOutdatedStore, type OutdatedStore } from './outdated-store';
import type { PresenceAwareness } from './presence-handle';
import { warnUnlessClosing } from './warn-unless-closing';

type User = { id: string; token: string };

/** The docs whose stored content can't be loaded, in this test. */
const unloadable = vi.hoisted(() => new Set<string>());
/** Holds back a doc's load until it resolves, in this test. */
const heldBack = vi.hoisted(() => new Map<string, Promise<void>>());

/** Holds back every record of what the server has until it resolves, in this test. */
const recordsHeldBack = vi.hoisted(() => ({ until: Promise.resolve() }));
/** Every record of what the server has that was started, in this test. */
const recordsStarted = vi.hoisted((): Promise<void>[] => []);

// Its own test covers when it logs. Here it does as in the app, unless a test replaces it.
vi.mock('./warn-unless-closing', { spy: true });

vi.mock('@coauthor/editor/persistence', async (importActual) => {
  const actual = await importActual<typeof import('@coauthor/editor/persistence')>();
  const mark: typeof actual.markUploaded = (...args) => {
    const record = recordsHeldBack.until.then(() => actual.markUploaded(...args));
    recordsStarted.push(record);
    return record;
  };
  return { ...actual, markUploaded: mark };
});

vi.mock('../editor/content-session', async (importActual) => {
  const actual = await importActual<typeof import('../editor/content-session')>();
  const open: typeof actual.openContentSession = (db, documentId, kind = 'content') => {
    const session = actual.openContentSession(db, documentId, kind);
    const held = heldBack.get(kind);
    if (held !== undefined) {
      return Object.defineProperty(session, 'loaded', { value: session.loaded.then(() => held) });
    }
    if (!unloadable.has(kind)) return session;
    const loaded = session.loaded.then(() => Promise.reject(new Error('unreadable')));
    loaded.catch(() => {});
    return Object.defineProperty(session, 'loaded', { value: loaded });
  };
  return { ...actual, openContentSession: open };
});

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
  unloadable.clear();
  heldBack.clear();
  recordsHeldBack.until = Promise.resolve();
  recordsStarted.length = 0;
});

/** What the server saw: sockets open now, documents asked for, and who was admitted. */
type Watched = {
  port: number;
  openSockets: Set<Socket>;
  asked: string[];
  admitted: { documentName: string; userId: string }[];
  /** Makes the server take `delay` ms over each sync message it is sent, from now on. */
  slow(delay: number): void;
  /** Makes the server take in no sync message for `documentName` until the result is called. */
  holdBack(documentName: string): () => void;
  /** Admits nobody to `documentName` until the result is called. */
  holdAdmission(documentName: string): () => void;
  /**
   * Refuses everyone, as the server does when it can't check their access, until the result is
   * called. Only this server: others share the database.
   */
  refuseAll(): () => void;
  /** Closes every connection to `documentName`, and to nothing else. */
  closeConnections(documentName: string): void;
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
    slow: (delay) => {
      server.hocuspocus.configuration.extensions.push({
        async beforeSync() {
          // The server's own slowness, not a wait for a result.
          await sleep(delay);
        },
      });
    },
    holdBack: (held) => {
      let letGo = () => {};
      const released = new Promise<void>((resolve) => (letGo = resolve));
      server.hocuspocus.configuration.extensions.push({
        async beforeSync({ documentName }: { documentName: string }) {
          if (documentName === held) await released;
        },
      });
      // However the test ends, nothing stays held back.
      cleanups.push(() => {
        letGo();
      });
      return () => {
        letGo();
      };
    },
    holdAdmission: (held) => {
      let letIn = () => {};
      const released = new Promise<void>((resolve) => (letIn = resolve));
      server.hocuspocus.configuration.extensions.push({
        async onAuthenticate({ documentName }: { documentName: string }) {
          if (documentName === held) await released;
        },
      });
      cleanups.push(() => {
        letIn();
      });
      return () => {
        letIn();
      };
    },
    refuseAll: () => {
      let refusing = true;
      server.hocuspocus.configuration.extensions.push({
        onAuthenticate: () =>
          refusing
            ? Promise.reject(Object.assign(new Error(), { reason: 'unavailable' }))
            : Promise.resolve(),
      });
      return () => {
        refusing = false;
      };
    },
    closeConnections: (documentName) => {
      server.hocuspocus.closeConnections(documentName);
    },
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await server.destroy();
      // As when the process ends: destroying an in-process server leaves open the sockets
      // with no open document.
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
  options: {
    releaseGraceMs?: number;
    uploadTimeoutMs?: number;
    presenceGraceMs?: number;
    schemaVersion?: number;
    outdated?: OutdatedStore;
    resetRetryMs?: number;
    askDelays?: AskDelays;
    locks?: Pick<LockManager, 'request' | 'query'>;
  } = {},
  db = createLocalDatabase(`test-${uuidv7()}`),
): ContentManager {
  const manager = createContentManager({
    db,
    url: `ws://127.0.0.1:${port}`,
    getToken,
    outdated: createOutdatedStore({ storage: memoryStorage(), window: undefined }),
    retryDelays: [50, 100],
    askDelays: { again: [0, 50], afterChange: 50, afterReceived: 50 },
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
  lease: Pick<ContentLease, 'getState'>,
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

/** Who was admitted to what, in a fixed order. */
const admittedTo = (server: Pick<Watched, 'admitted'>) =>
  [...server.admitted].sort((a, b) => a.documentName.localeCompare(b.documentName));
const bothDocs = (documentId: string, { id: userId }: User) => [
  { documentName: `doc:${documentId}`, userId },
  { documentName: `doc:${documentId}:comments`, userId },
];

/** Opens `documentId` on a fresh device and resolves once it is synced with the server. */
async function openLive(manager: ContentManager, documentId: string, user: User) {
  const lease = manager.acquire(documentId, user.id);
  lease.setOnServer();
  manager.resume(user.id);
  await until(lease, isSynced);
  // Both docs are in, so a test that then closes the document finds nothing on its way.
  await until(lease.comments, isSettled);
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
  await until(lease.comments, isSynced);
  expect(admittedTo(server)).toEqual(bothDocs(documentId, owner));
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
  await sleep(300);
  const asked = server.asked.length;

  manager.pause();
  manager.resume(other.id);
  await sleep(300);
  expect(server.asked).toHaveLength(asked);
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
  expect(admittedTo(first)).toEqual(bothDocs(documentId, owner));

  // A second valid token (another user's, so the server shows which one it got), then the
  // server restarts and the socket reconnects by itself. Real refreshes keep the same user.
  token = other.token;
  await first.stop();
  await until(lease, (s) => s.kind === 'offline');
  const second = await startServer(first.port);
  await until(lease, isSynced, 10_000);
  await until(lease.comments, isSynced, 10_000);
  expect(admittedTo(second)).toEqual(bothDocs(documentId, other));
});

// Presence (presence design, 4.1b). The hold is off, so what a lease shows is what is live.

const CURSOR = {
  anchor: { tname: 'default', assoc: 0 },
  head: { tname: 'default', assoc: 0 },
};

/** Resolves once `lease` sees a live state of `userId` with `cursor`, within `timeout` ms. */
function seesPresence(lease: ContentLease, userId: string, timeout = 2000) {
  return vi.waitFor(
    () => {
      const found = [...lease.presence.getStates().values()].some(
        (state) =>
          (state.user as { id?: unknown } | undefined)?.id === userId &&
          JSON.stringify(state.cursor) === JSON.stringify(CURSOR),
      );
      if (!found)
        throw new Error(
          `no presence of ${userId}: ${JSON.stringify([...lease.presence.getStates()])}`,
        );
    },
    { timeout, interval: 10 },
  );
}

function seesNoPresence(lease: ContentLease, userId: string, timeout = 2000) {
  return vi.waitFor(
    () => {
      const found = [...lease.presence.getStates().values()].some(
        (state) => (state.user as { id?: unknown } | undefined)?.id === userId,
      );
      if (found) throw new Error(`still sees ${userId}`);
    },
    { timeout, interval: 10 },
  );
}

/** Every awareness a lease's handle takes over, from before it first connects. */
function watchAdopted(lease: ContentLease): PresenceAwareness[] {
  const adopted: PresenceAwareness[] = [];
  const adopt = lease.presence.adopt.bind(lease.presence);
  vi.spyOn(lease.presence, 'adopt').mockImplementation((awareness) => {
    adopted.push(awareness);
    adopt(awareness);
  });
  return adopted;
}

/** Owner and other on one document, each showing a cursor, each seeing the other. */
async function twoPresent(port: number) {
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const ownerManager = managerFor(port, tokenOf(owner), { presenceGraceMs: 0 });
  const otherManager = managerFor(port, tokenOf(other), { presenceGraceMs: 0 });
  const a = ownerManager.acquire(documentId, owner.id);
  const adopted = watchAdopted(a);
  a.setOnServer();
  ownerManager.resume(owner.id);
  await until(a, isSynced);
  const b = await openLive(otherManager, documentId, other);
  a.presence.setLocalStateField('cursor', CURSOR);
  b.presence.setLocalStateField('cursor', CURSOR);
  await seesPresence(b, owner.id, 5000);
  await seesPresence(a, other.id, 5000);
  return { documentId, ownerManager, otherManager, a, adopted, b };
}

test('presence returns after a pause then resume', async () => {
  const { port } = await startServer();
  const { ownerManager, a, b } = await twoPresent(port);

  ownerManager.pause();
  await seesNoPresence(b, owner.id);
  expect(a.presence.isLive()).toBe(false);
  ownerManager.resume(owner.id);
  await until(a, isSynced);
  await seesPresence(b, owner.id);
  await seesPresence(a, other.id);
});

test('presence returns after an unavailable retry', async () => {
  const server = await startServer();
  const { a, b } = await twoPresent(server.port);

  const admitAgain = server.refuseAll();
  for (const socket of server.openSockets) socket.destroy();
  await until(a, (state) => state.kind === 'unavailable');
  admitAgain();
  await until(a, isSynced);
  await until(b, isSynced);
  await seesPresence(b, owner.id);
  await seesPresence(a, other.id);
});

test('presence returns after a socket drop', async () => {
  const server = await startServer();
  const { a, b } = await twoPresent(server.port);

  for (const socket of server.openSockets) socket.destroy();
  await until(a, (state) => state.kind === 'offline');
  await seesNoPresence(a, other.id);
  await until(a, isSynced, 10_000);
  await until(b, isSynced, 10_000);
  await seesPresence(b, owner.id);
  await seesPresence(a, other.id);
});

test('releasing clears this user’s presence even while unsent edits keep the document open', async () => {
  const { port } = await startServer();
  const { a, adopted, b } = await twoPresent(port);
  a.session.doc.getText('t').insert(0, 'written just before closing');
  a.release();
  expect(a.session.doc.isDestroyed).toBe(false);
  expect(adopted.at(-1)?.getLocalState()).toBeNull();
  await seesNoPresence(b, owner.id);
});

test('acquired again while it lingers, this user’s presence comes back', async () => {
  const { port } = await startServer();
  const { documentId, ownerManager, a, adopted, b } = await twoPresent(port);
  a.session.doc.getText('t').insert(0, 'kept');
  a.release();
  const again = ownerManager.acquire(documentId, owner.id);
  expect(again.presence).toBe(a.presence);
  // Not null: the cursor plugin publishes nothing while the local state is null.
  expect(adopted.at(-1)?.getLocalState()).toEqual({});
  again.presence.setLocalStateField('cursor', CURSOR);
  // What goes out to peers: the cursor, not the null the release wrote.
  expect(adopted.at(-1)?.getLocalState()).toEqual({ cursor: CURSOR });
  await seesPresence(b, owner.id);
});

test('another user who takes this user’s client ID in a reconnect gap doesn’t hide them', async () => {
  const { port } = await startServer();
  const { documentId, ownerManager, a, adopted, b } = await twoPresent(port);
  const taken = a.presence.clientId;

  ownerManager.pause();
  await seesNoPresence(b, owner.id);
  // The other user writes the owner's client ID from a connection of their own, far above
  // any clock the owner reached, so the server takes it.
  const doc = new Y.Doc();
  doc.clientID = taken;
  const socket = new HocuspocusProviderWebsocket({
    url: `ws://127.0.0.1:${port}`,
    autoConnect: false,
  });
  const provider = new HocuspocusProvider({
    name: `doc:${documentId}`,
    document: doc,
    websocketProvider: socket,
    token: other.token,
  });
  cleanups.push(() => {
    provider.destroy();
    socket.destroy();
  });
  provider.attach();
  void socket.connect();
  await vi.waitFor(() => {
    expect(provider.isSynced).toBe(true);
  });
  provider.awareness?.meta.set(taken, { clock: 1000, lastUpdated: Date.now() });
  provider.setAwarenessField('cursor', CURSOR);
  // The server took it: the other user's editor sees it, under the other user.
  await vi.waitFor(() => {
    expect(b.presence.getStates().get(taken)).toMatchObject({ user: { id: other.id } });
  });

  ownerManager.resume(owner.id);
  await until(a, isSynced);
  // The owner's next provider is told about the taken client ID, and the owner moves off it.
  await vi.waitFor(() => {
    expect(a.presence.clientId).not.toBe(taken);
  });
  expect(adopted.at(-1)?.clientID).toBe(a.presence.clientId);
  await seesPresence(b, owner.id);

  // Reconnecting after the move: the new provider still announces the doc's client ID, which
  // must not throw, and the owner stays visible under the moved one.
  ownerManager.pause();
  await seesNoPresence(b, owner.id);
  ownerManager.resume(owner.id);
  await until(a, isSynced);
  await seesPresence(b, owner.id);
});

test('observe never opens a document', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(server.port, tokenOf(owner));
  manager.resume(owner.id);

  expect(manager.observe(documentId, owner.id)).toBeNull();
  await sleep(300);
  expect(server.asked).toEqual([]);
  expect(server.openSockets.size).toBe(0);
});

test('observe follows an open document and ends with it', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(port, tokenOf(owner));
  const lease = manager.acquire(documentId, owner.id);
  const watch = manager.observe(documentId, owner.id);
  if (watch === null) throw new Error('not observed');
  let calls = 0;
  watch.subscribe(() => {
    calls += 1;
  });

  lease.setOnServer();
  manager.resume(owner.id);
  await until(lease, isSettled);
  await until(lease.comments, isSettled);
  expect(watch.getState()).toEqual(lease.getState());
  expect(calls).toBeGreaterThan(0);

  lease.release();
  expect(watch.getState()).toBeNull();
  expect(manager.observe(documentId, owner.id)).toBeNull();
});

test("observe is null for another user's entry", async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(port, tokenOf(owner));
  manager.acquire(documentId, owner.id);
  expect(manager.observe(documentId, other.id)).toBeNull();
});

test('discard closes at once with leases and edits in flight', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(port, tokenOf(owner));
  const lease = await openLive(manager, documentId, owner);

  const watch = manager.observe(documentId, owner.id);
  if (watch === null) throw new Error('not observed');
  const seen: (ConnectionState | null)[] = [];
  watch.subscribe(() => seen.push(watch.getState()));

  lease.session.doc.getText('t').insert(0, 'about to be discarded');
  manager.discard(documentId);

  expect(seen.at(-1)).toBeNull();
  expect(manager.observe(documentId, owner.id)).toBeNull();
  expect(lease.getState()).toEqual({ kind: 'paused' });
  expect(lease.session.doc.isDestroyed).toBe(true);
  expect(() => {
    lease.release();
  }).not.toThrow();
  // Discarding what isn't open does nothing.
  expect(() => {
    manager.discard(documentId);
  }).not.toThrow();
});

test('discard leaves other documents connected', async () => {
  const server = await startServer();
  const a = await seedDocument(owner.id);
  const b = await seedDocument(owner.id);
  const manager = managerFor(server.port, tokenOf(owner));
  await openLive(manager, a, owner);
  const bLease = await openLive(manager, b, owner);
  const sockets = server.openSockets.size;

  manager.discard(a);
  await sleep(300);
  expect(bLease.getState().kind).toBe('connected');
  expect(server.openSockets.size).toBe(sockets);
});

// Comments (comments design, 4.10b): a second doc beside the content, on the same socket.

const comments = (lease: ContentLease) => lease.comments.session.doc.getText('t');

test('lists a document from its first lease to its last release, with its states', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(port, tokenOf(owner));
  expect(manager.openDocuments()).toEqual([]);

  const first = manager.acquire(documentId, owner.id);
  const second = manager.acquire(documentId, owner.id);
  const waiting = { kind: 'waiting' };
  expect(manager.openDocuments()).toEqual([{ documentId, content: waiting, comments: waiting }]);

  first.setOnServer();
  manager.resume(owner.id);
  await until(first, isSettled);
  await until(first.comments, isSettled);
  expect(manager.openDocuments()).toEqual([
    { documentId, content: first.getState(), comments: first.comments.getState() },
  ]);

  first.release();
  expect(manager.openDocuments()).toHaveLength(1);
  second.release();
  expect(manager.openDocuments()).toEqual([]);
});

/** What `openDocuments` said at each call of an `onOpenChange` listener. */
function hearOpen(manager: ContentManager) {
  const heard: ReturnType<ContentManager['openDocuments']>[] = [];
  const stop = manager.onOpenChange(() => heard.push(manager.openDocuments()));
  const last = () => heard.at(-1)?.map(({ content, comments }) => [content.kind, comments.kind]);
  return { heard, last, stop };
}

test('tells listeners about opening, releasing, each connection change, pause, resume and closeAll', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(server.port, tokenOf(owner));
  const { heard, last, stop } = hearOpen(manager);

  const lease = manager.acquire(documentId, owner.id);
  expect(last()).toEqual([['waiting', 'waiting']]);
  lease.setOnServer();
  manager.resume(owner.id);
  // What was heard last is what stands: no change went untold.
  const upToDate = () =>
    vi.waitFor(() => {
      expect(isSettled(lease.getState())).toBe(true);
      expect(isSettled(lease.comments.getState())).toBe(true);
      expect(heard.at(-1)).toEqual(manager.openDocuments());
    });
  await upToDate();
  expect(heard.map(([open]) => open?.content.kind)).toContain('connecting');

  manager.pause();
  expect(last()).toEqual([['paused', 'paused']]);
  manager.resume(owner.id);
  await upToDate();
  expect(last()).toEqual([['connected', 'connected']]);

  await server.stop();
  await vi.waitFor(() => {
    expect(last()).toEqual([['offline', 'offline']]);
  });

  lease.release();
  expect(last()).toEqual([]);
  manager.acquire(documentId, owner.id);
  expect(last()).toHaveLength(1);
  manager.closeAll();
  expect(last()).toEqual([]);

  stop();
  const calls = heard.length;
  manager.acquire(documentId, owner.id);
  expect(heard).toHaveLength(calls);
});

test('tells listeners when a session ends at start, and when an open document is closed for them', () => {
  // No server: nothing here connects.
  const manager = managerFor(1, tokenOf(owner));
  const documentId = uuidv7();
  const { last } = hearOpen(manager);
  manager.acquire(documentId, owner.id);

  manager.pause();
  expect(last()).toEqual([['paused', 'paused']]);
  manager.resume(owner.id);
  expect(last()).toEqual([['waiting', 'waiting']]);

  manager.discard(documentId);
  expect(last()).toEqual([]);

  manager.acquire(documentId, owner.id);
  manager.resume(other.id);
  expect(last()).toEqual([]);

  // Acquired for someone else, the stale entry closes and theirs opens.
  manager.acquire(documentId, owner.id);
  manager.acquire(documentId, other.id);
  expect(last()).toEqual([['waiting', 'waiting']]);
});

test("a document open only for a background upload, or lingering after its release, isn't listed", async () => {
  const server = await startServer();
  const uploading = await seedDocument(owner.id);
  const { manager } = await deviceWithChanges(server.port, uploading, owner);
  const answerUpload = server.holdBack(`doc:${uploading}:comments`);
  const upload = manager.uploadInBackground(uploading, owner.id);
  await untilOpen(manager, uploading, owner, isSettled);
  expect(manager.openDocuments()).toEqual([]);

  const lingering = await seedDocument(owner.id);
  const lease = await openLive(manager, lingering, owner);
  const answerComments = server.holdBack(`doc:${lingering}:comments`);
  comments(lease).insert(0, 'just before closing');
  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(false);
  expect(manager.openDocuments()).toEqual([]);

  answerUpload();
  answerComments();
  expect(await upload).toEqual(FINISHED);
});

test("a comment reaches another user's device, and survives a reload", async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'commenter');
  const db = createLocalDatabase(`test-${uuidv7()}`);
  const a = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  const manager = managerFor(port, tokenOf(other), {}, db);
  const b = await openLive(manager, documentId, other);

  comments(b).insert(0, 'from a commenter');
  await vi.waitFor(() => {
    expect(comments(a).toJSON()).toBe('from a commenter');
  });
  comments(a).insert(0, 'answered ');
  await vi.waitFor(() => {
    expect(comments(b).toJSON()).toBe('answered from a commenter');
  });
  expect(text(a)).toBe('');

  // Opened again with no server in sight, from what the device stored.
  await until(b.comments, isSettled);
  b.release();
  const reloaded = managerFor(1, tokenOf(other), {}, db).acquire(documentId, other.id);
  await reloaded.comments.session.loaded;
  expect(comments(reloaded).toJSON()).toBe('answered from a commenter');
});

test("a commenter's comment made just before closing still arrives", async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'commenter');
  const lease = await openLive(managerFor(port, tokenOf(other)), documentId, other);
  await until(lease, isSynced);

  comments(lease).insert(0, 'one last thing');
  lease.release();
  expect(lease.comments.session.doc.isDestroyed).toBe(false);
  await vi.waitFor(() => {
    expect(lease.comments.session.doc.isDestroyed).toBe(true);
  });
  expect(lease.session.doc.isDestroyed).toBe(true);
  const reader = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  expect(comments(reader).toJSON()).toBe('one last thing');
});

test('each connection has its own answer, and a role change moves each', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'commenter');
  const lease = await openLive(managerFor(port, tokenOf(other)), documentId, other);
  const answers = (content: boolean, commenting: boolean) =>
    vi.waitFor(
      () => {
        expect([lease.getState(), lease.comments.getState()]).toMatchObject([
          { kind: 'connected', synced: true, readOnly: content },
          { kind: 'connected', synced: true, readOnly: commenting },
        ]);
      },
      { timeout: 5000 },
    );
  await answers(true, false);
  await setGrantRole(documentId, other.id, 'viewer');
  await answers(true, true);
  await setGrantRole(documentId, other.id, 'editor');
  await answers(false, false);
  comments(lease).insert(0, 'as an editor');
  await until(lease.comments, isSettled);
});

test('a read-only answer still shows while paused', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'viewer');
  const manager = managerFor(port, tokenOf(other));
  const lease = await openLive(manager, documentId, other);

  manager.pause();
  const paused = { kind: 'paused', wasReadOnly: true };
  expect([lease.getState(), lease.comments.getState()]).toEqual([paused, paused]);
});

test('an outdated app may still comment', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const outdated = managerFor(port, tokenOf(owner), { schemaVersion: 0 });
  const lease = await openLive(outdated, documentId, owner);
  expect(lease.getState()).toMatchObject({ readOnly: true });
  expect(lease.comments.getState()).toMatchObject({ readOnly: false });
  comments(lease).insert(0, 'from an old app');
  const reader = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  await vi.waitFor(() => {
    expect(comments(reader).toJSON()).toBe('from an old app');
  });
});

test('both docs share one socket, and pause, resume, discard and closeAll act on both', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(server.port, tokenOf(owner));
  const lease = await openLive(manager, documentId, owner);
  expect(server.openSockets.size).toBe(1);
  const watch = manager.observe(documentId, owner.id);
  expect(watch?.getCommentsState()).toEqual(lease.comments.getState());

  let calls = 0;
  lease.subscribe(() => (calls += 1));
  manager.pause();
  expect(lease.comments.getState()).toEqual({ kind: 'paused' });
  comments(lease).insert(0, 'while paused');
  calls = 0;
  manager.resume(owner.id);
  await until(lease.comments, isSettled);
  expect(calls).toBeGreaterThan(0);

  manager.discard(documentId);
  expect(lease.comments.session.doc.isDestroyed).toBe(true);
  expect(watch?.getCommentsState()).toBeNull();
  const again = await openLive(manager, documentId, owner);
  expect(comments(again).toJSON()).toBe('while paused');
  manager.closeAll();
  expect(again.comments.session.doc.isDestroyed).toBe(true);
  expect(again.comments.getState()).toEqual({ kind: 'paused' });
});

test('comments that cannot load leave the content working', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  unloadable.add('comments');
  const manager = managerFor(server.port, tokenOf(owner));
  const lease = manager.acquire(documentId, owner.id);
  lease.setOnServer();
  manager.resume(owner.id);
  await until(lease, isSettled);
  await sleep(300);
  expect(lease.comments.getState()).toEqual({ kind: 'waiting' });
  expect(server.asked).toEqual([`doc:${documentId}`]);
  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(true);
});

test('comments never connect when the content cannot load', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  unloadable.add('content');
  const manager = managerFor(server.port, tokenOf(owner));
  const lease = manager.acquire(documentId, owner.id);
  lease.setOnServer();
  manager.resume(owner.id);
  await lease.comments.session.loaded;
  await sleep(300);
  expect(server.asked).toEqual([]);
});

test('comments that load first wait for the content', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  let letContentLoad = () => {};
  heldBack.set('content', new Promise((resolve) => (letContentLoad = resolve)));
  const manager = managerFor(server.port, tokenOf(owner));
  const lease = manager.acquire(documentId, owner.id);
  lease.setOnServer();
  manager.resume(owner.id);
  await lease.comments.session.loaded;
  await sleep(300);
  expect(server.asked).toEqual([]);

  letContentLoad();
  await until(lease, isSettled);
  await until(lease.comments, isSettled);
  expect(admittedTo(server)).toEqual(bothDocs(documentId, owner));
});

test('losing access stops both, for good', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const manager = managerFor(server.port, tokenOf(other));
  const lease = await openLive(manager, documentId, other);
  await revokeGrant(documentId, other.id);
  await until(lease, (state) => state.kind === 'refused');
  await sleep(300);
  expect(['refused', 'paused']).toContain(lease.comments.getState().kind);
  const asked = server.asked.length;
  manager.pause();
  manager.resume(other.id);
  await sleep(300);
  expect(server.asked).toHaveLength(asked);
});

test('only the content carries presence', async () => {
  const { port } = await startServer();
  const { documentId, b } = await twoPresent(port);
  // A connection to the comments doc sees nobody, while both are present on the content.
  const doc = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}` });
  const provider = new HocuspocusProvider({
    name: `doc:${documentId}:comments`,
    document: doc,
    websocketProvider: socket,
    token: owner.token,
  });
  cleanups.push(() => {
    provider.destroy();
    socket.destroy();
  });
  provider.attach();
  await vi.waitFor(() => {
    expect(provider.isSynced).toBe(true);
  });
  b.presence.setLocalStateField('cursor', CURSOR);
  await sleep(300);
  expect([...(provider.awareness?.getStates().keys() ?? [])]).toEqual([doc.clientID]);
});

// What the server has of each document (background upload design, 5.8).

/** A device's database, for a test that reads it beside the manager using it. */
const newDatabase = () => createLocalDatabase(`test-${uuidv7()}`);

/** Which of the docs saved in `db` are waiting, in a fixed order. */
const waitingKinds = async (db: LocalDatabase) =>
  (await waitingContent(db)).map(({ kind }) => kind).sort();

/** The last saved row the server is known to have, of the content and of the comments. */
const recorded = async (db: LocalDatabase, documentId: string) =>
  (await db.contentUploads.bulkGet([documentId, `${documentId}:comments`])).map(
    (row) => row?.through ?? 0,
  );

/** Resolves once both records are past `before` with nothing waiting; returns the new ones. */
function untilRecorded(db: LocalDatabase, documentId: string, before = [0, 0]) {
  return vi.waitFor(
    async () => {
      const now = await recorded(db, documentId);
      expect(now.map((through, index) => through > (before[index] ?? 0))).toEqual([true, true]);
      expect(await waitingContent(db)).toEqual([]);
      return now;
    },
    { timeout: 5000 },
  );
}

/** Drops every connection to the server, and waits for the document to notice. */
async function dropSockets(server: Watched, lease: ContentLease): Promise<void> {
  for (const socket of server.openSockets) socket.destroy();
  await until(lease, (state) => state.kind === 'offline');
}

test('an open document stops waiting once the server has it', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const manager = managerFor(port, tokenOf(owner), {}, db);
  const lease = manager.acquire(documentId, owner.id);
  await Promise.all([lease.session.loaded, lease.comments.session.loaded]);
  lease.session.doc.getText('t').insert(0, 'before connecting');
  comments(lease).insert(0, 'before connecting');
  await vi.waitFor(async () => {
    expect(await waitingKinds(db)).toEqual(['comments', 'content']);
  });

  lease.setOnServer();
  manager.resume(owner.id);
  const connected = await untilRecorded(db, documentId);

  lease.session.doc.getText('t').insert(0, 'while open, ');
  comments(lease).insert(0, 'while open, ');
  await untilRecorded(db, documentId, connected);
});

test('changes received from others stop waiting too', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'viewer');
  const db = newDatabase();
  const writer = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  const viewer = await openLive(managerFor(port, tokenOf(other), {}, db), documentId, other);
  expect(viewer.getState()).toMatchObject({ readOnly: true });

  writer.session.doc.getText('t').insert(0, 'from the owner');
  comments(writer).insert(0, 'from the owner');
  await untilRecorded(db, documentId);
  expect([text(viewer), comments(viewer).toJSON()]).toEqual(['from the owner', 'from the owner']);
});

/** Types into `lease` without ever pausing for as long as the server is asked after, until stopped. */
function typeSteadily(lease: ContentLease): () => void {
  // Someone else's typing, not a wait for a result.
  const timer = setInterval(() => {
    lease.session.doc.getText('t').insert(0, 'x');
  }, 20);
  const stop = () => {
    clearInterval(timer);
  };
  cleanups.push(stop);
  return stop;
}

/** Resolves once `count` more characters have reached `lease`. */
function untilReceived(lease: ContentLease, count: number): Promise<void> {
  const enough = text(lease).length + count;
  return vi.waitFor(
    () => {
      expect(text(lease).length).toBeGreaterThanOrEqual(enough);
    },
    { timeout: 10_000 },
  );
}

test("while someone types without pausing, a viewer's document never waits", async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'viewer');
  const db = newDatabase();
  const writer = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  const viewer = await openLive(managerFor(port, tokenOf(other), {}, db), documentId, other);

  typeSteadily(writer);
  await untilReceived(viewer, 1);
  const seen: string[][] = [];
  const until40 = untilReceived(viewer, 40);
  let done = false;
  void until40.finally(() => (done = true));
  while (!done) seen.push(await waitingKinds(db));
  await until40;

  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((kinds) => kinds.length > 0)).toEqual([]);
});

test("an editor's own edit stops waiting while someone else keeps typing", async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const db = newDatabase();
  const writer = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  const editor = await openLive(managerFor(port, tokenOf(other), {}, db), documentId, other);

  typeSteadily(writer);
  await untilReceived(editor, 5);
  editor.session.doc.getText('own').insert(0, 'mine');
  await vi.waitFor(async () => {
    expect(await waitingKinds(db)).toEqual(['content']);
  });
  await vi.waitFor(
    async () => {
      expect(await waitingContent(db)).toEqual([]);
    },
    { timeout: 5000 },
  );
  // The typing went on throughout.
  await untilReceived(editor, 5);
});

test('changes that lost their mark stop waiting while someone else keeps typing', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const db = newDatabase();
  const writer = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  const editor = await openLive(managerFor(port, tokenOf(other), {}, db), documentId, other);
  // As when `y-dexie` merges rows: the merged one has no mark.
  let losesMark = true;
  db.table<{ received?: 1 }>('$contents.doc_updates').hook('creating', (_key, row) => {
    if (losesMark) delete row.received;
  });

  typeSteadily(writer);
  await vi.waitFor(async () => {
    expect(await waitingKinds(db)).toEqual(['content']);
  });
  losesMark = false;

  await vi.waitFor(
    async () => {
      expect(await waitingContent(db)).toEqual([]);
    },
    { timeout: 5000 },
  );
  await untilReceived(editor, 5);
});

/**
 * From now on, nothing more can be saved in `db`'s documents: the device is full. Returns what makes
 * room again.
 */
function fillDevice(db: LocalDatabase): () => void {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const add = vi
    .spyOn(db.table('$contents.doc_updates'), 'add')
    .mockRejectedValue(new DOMException('The quota has been exceeded.', 'QuotaExceededError'));
  cleanups.push(() => {
    add.mockRestore();
    warn.mockRestore();
  });
  return () => {
    add.mockRestore();
  };
}

test('an edit that failed to save is listed until the server has it', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const manager = managerFor(server.port, tokenOf(owner), {}, db);
  const lease = await openLive(manager, documentId, owner);
  await until(lease, isSettled);
  const changed = vi.fn<() => void>();
  manager.onUnsavedChange(changed);
  await server.stop();
  await until(lease, (state) => state.kind === 'offline');

  fillDevice(db);
  expect(manager.unsavedDocuments()).toEqual([]);
  lease.session.doc.getText('t').insert(0, 'only in the open document');
  await vi.waitFor(() => {
    expect(manager.unsavedDocuments()).toEqual([documentId]);
  });
  expect(changed).toHaveBeenCalled();
  // As sign-out does before it clears, and again if it is cancelled.
  manager.pause();
  expect(manager.unsavedDocuments()).toEqual([documentId]);
  manager.resume(owner.id);
  expect(manager.unsavedDocuments()).toEqual([documentId]);

  const listed: string[][] = [];
  const stop = manager.onUnsavedChange(() => listed.push(manager.unsavedDocuments()));
  await startServer(server.port);
  await vi.waitFor(
    () => {
      expect(listed.at(-1)).toEqual([]);
    },
    { timeout: 10_000 },
  );
  stop();
  expect(await serverText(server.port, documentId)).toBe('only in the open document');
});

test('an edit that failed to save is gone from the list once its document closes', async () => {
  const documentId = uuidv7();
  const db = newDatabase();
  // Never on the server, so nothing connects.
  const manager = managerFor(1, tokenOf(owner), {}, db);
  const lease = manager.acquire(documentId, owner.id);
  await lease.session.loaded;
  fillDevice(db);
  lease.session.doc.getText('t').insert(0, 'only in the open document');
  await vi.waitFor(() => {
    expect(manager.unsavedDocuments()).toEqual([documentId]);
  });
  const listed: string[][] = [];
  manager.onUnsavedChange(() => listed.push(manager.unsavedDocuments()));

  manager.closeAll();

  expect(listed).toEqual([[]]);
});

const unsavedLock = (db: LocalDatabase, documentId: string) =>
  `coauthor-unsaved:${db.name}:${documentId}`;

test('an edit that failed to save holds a lock until the server has it', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const { locks, held } = watchLocks();
  const manager = managerFor(server.port, tokenOf(owner), { locks }, db);
  const lease = await openLive(manager, documentId, owner);
  await until(lease, isSettled);
  await server.stop();
  await until(lease, (state) => state.kind === 'offline');
  expect(held).not.toContain(unsavedLock(db, documentId));

  fillDevice(db);
  lease.session.doc.getText('t').insert(0, 'only in the open document');
  await vi.waitFor(() => {
    expect(held).toContain(unsavedLock(db, documentId));
  });

  await startServer(server.port);
  await vi.waitFor(
    () => {
      expect(held).not.toContain(unsavedLock(db, documentId));
    },
    { timeout: 10_000 },
  );
  expect(manager.unsavedDocuments()).toEqual([]);
});

test('that lock goes when the document closes', async () => {
  const documentId = uuidv7();
  const db = newDatabase();
  const { locks, held } = watchLocks();
  // Never on the server, so nothing connects.
  const manager = managerFor(1, tokenOf(owner), { locks }, db);
  const lease = manager.acquire(documentId, owner.id);
  await lease.session.loaded;
  fillDevice(db);
  lease.session.doc.getText('t').insert(0, 'only in the open document');
  await vi.waitFor(() => {
    expect(held).toContain(unsavedLock(db, documentId));
  });

  manager.closeAll();

  await vi.waitFor(() => {
    expect(held).toEqual([]);
  });
});

/** A document that was never on the server, left with an edit that the full device couldn't save. */
async function leftUnsaved() {
  const documentId = uuidv7();
  const db = newDatabase();
  const { locks, held } = watchLocks();
  const manager = managerFor(1, tokenOf(owner), { locks }, db);
  const lease = manager.acquire(documentId, owner.id);
  await lease.session.loaded;
  const makeRoom = fillDevice(db);
  lease.session.doc.getText('t').insert(0, 'only in the open document');
  await vi.waitFor(() => {
    expect(manager.unsavedDocuments()).toEqual([documentId]);
  });
  lease.release();
  return { documentId, db, manager, lease, held, makeRoom };
}

test('left with an unsaved edit, a document stays open until the device has it', async () => {
  const { documentId, db, manager, lease, held, makeRoom } = await leftUnsaved();
  expect(manager.unsavedDocuments()).toEqual([documentId]);
  expect(held).toContain(unsavedLock(db, documentId));
  expect(lease.session.doc.isDestroyed).toBe(false);

  makeRoom();
  await vi.waitFor(
    () => {
      expect(held).toEqual([]);
    },
    { timeout: 5000 },
  );
  expect(manager.unsavedDocuments()).toEqual([]);
  expect(lease.session.doc.isDestroyed).toBe(true);
  const again = manager.acquire(documentId, owner.id);
  await again.session.loaded;
  expect(text(again)).toBe('only in the open document');
});

test('left with an unsaved edit, a document stays open until the server has it', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const { locks, held } = watchLocks();
  const manager = managerFor(server.port, tokenOf(owner), { locks }, db);
  const lease = await openLive(manager, documentId, owner);
  await until(lease, isSettled);
  await server.stop();
  await until(lease, (state) => state.kind === 'offline');
  fillDevice(db);
  lease.session.doc.getText('t').insert(0, 'only in the open document');
  await vi.waitFor(() => {
    expect(manager.unsavedDocuments()).toEqual([documentId]);
  });

  lease.release();
  expect(manager.unsavedDocuments()).toEqual([documentId]);
  await startServer(server.port);
  await vi.waitFor(
    () => {
      expect(held).toEqual([]);
    },
    { timeout: 10_000 },
  );
  expect(await serverText(server.port, documentId)).toBe('only in the open document');
});

test('opened again meanwhile, a document left with an unsaved edit shows it', async () => {
  const { documentId, manager, lease, makeRoom } = await leftUnsaved();
  const again = manager.acquire(documentId, owner.id);
  expect(again.session.doc).toBe(lease.session.doc);
  expect(text(again)).toBe('only in the open document');
  makeRoom();
  await vi.waitFor(
    () => {
      expect(manager.unsavedDocuments()).toEqual([]);
    },
    { timeout: 5000 },
  );
  // A screen has it now.
  expect(again.session.doc.isDestroyed).toBe(false);
});

test('left with an unsaved edit, a document closes once it is removed from the device', async () => {
  const { documentId, db, manager, lease, held, makeRoom } = await leftUnsaved();
  await clearPersistence(db, documentId);
  await vi.waitFor(() => {
    expect(held).toEqual([]);
  });
  expect(manager.unsavedDocuments()).toEqual([]);
  makeRoom();
  // A late try would write now.
  await lease.session.saveMissing();
  expect(await db.contents.count()).toBe(0);
  expect(await db.table('$contents.doc_updates').count()).toBe(0);
});

test('an edit the server lacks counts, though an earlier one it has failed to save too', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const manager = managerFor(server.port, tokenOf(owner), {}, db);
  const lease = await openLive(manager, documentId, owner);
  await until(lease, isSettled);
  fillDevice(db);
  lease.session.doc.getText('t').insert(0, 'on the server');
  await vi.waitFor(() => {
    expect(lease.session.saveFailed).toBe(true);
  });
  await until(lease, isSettled);
  await vi.waitFor(() => {
    expect(manager.unsavedDocuments()).toEqual([]);
  });
  await server.stop();
  await until(lease, (state) => state.kind === 'offline');
  const listed: string[][] = [];
  manager.onUnsavedChange(() => listed.push(manager.unsavedDocuments()));

  lease.session.doc.getText('t').insert(0, 'only here, ');
  await vi.waitFor(() => {
    expect(listed.at(-1)).toEqual([documentId]);
  });
});

// What is saved again counts as waiting, though the server may have had it for long.
test.each(['editor', 'viewer'] as const)(
  'saved again on the device of an %s, what the server has stops waiting',
  async (role) => {
    const { port } = await startServer();
    const documentId = await seedDocument(owner.id);
    await seedGrant(documentId, other.id, role);
    const writer = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
    await until(writer, isSettled);
    const db = newDatabase();
    const lease = await openLive(managerFor(port, tokenOf(other), {}, db), documentId, other);
    await until(lease, isSettled);
    const makeRoom = fillDevice(db);
    const typing = role === 'editor' ? lease : writer;
    typing.session.doc.getText('t').insert(0, 'on the server');
    await vi.waitFor(() => {
      expect(lease.session.saveFailed).toBe(true);
    });
    await vi.waitFor(async () => {
      expect(await serverText(port, documentId)).toBe('on the server');
    });
    await until(lease, isSettled);

    makeRoom();
    await vi.waitFor(
      () => {
        expect(lease.session.saveFailed).toBe(false);
      },
      { timeout: 5000 },
    );
    await vi.waitFor(async () => {
      expect(await waitingContent(db)).toEqual([]);
    });
  },
);

test('an edit that failed to save stays listed where the server refuses it', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'viewer');
  const db = newDatabase();
  const manager = managerFor(port, tokenOf(other), {}, db);
  const lease = await openLive(manager, documentId, other);

  fillDevice(db);
  lease.session.doc.getText('t').insert(0, 'refused');
  await vi.waitFor(() => {
    expect(manager.unsavedDocuments()).toEqual([documentId]);
  });
  // Once the server has been asked again, and has answered without it.
  manager.pause();
  manager.resume(other.id);
  await until(lease, isSynced);
  expect(manager.unsavedDocuments()).toEqual([documentId]);
});

test('a comment that failed to save counts, beside read-only content', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'commenter');
  const db = newDatabase();
  const manager = managerFor(server.port, tokenOf(other), {}, db);
  const lease = await openLive(manager, documentId, other);
  const letGo = server.holdBack(`doc:${documentId}:comments`);

  fillDevice(db);
  comments(lease).insert(0, 'only in the open document');
  await vi.waitFor(() => {
    expect(manager.unsavedDocuments()).toEqual([documentId]);
  });

  letGo();
  await vi.waitFor(() => {
    expect(manager.unsavedDocuments()).toEqual([]);
  });
});

test("someone else's change that failed to save isn't listed", async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'viewer');
  const db = newDatabase();
  const writer = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  const manager = managerFor(port, tokenOf(other), {}, db);
  const viewer = await openLive(manager, documentId, other);

  fillDevice(db);
  const seen: string[][] = [];
  manager.onUnsavedChange(() => seen.push(manager.unsavedDocuments()));
  writer.session.doc.getText('t').insert(0, 'theirs');
  await vi.waitFor(() => {
    expect(viewer.session.saveFailed).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
  });

  expect(text(viewer)).toBe('theirs');
  expect(seen.flat()).toEqual([]);
  expect(manager.unsavedDocuments()).toEqual([]);
  // So it doesn't keep the document open either.
  viewer.release();
  expect(viewer.session.doc.isDestroyed).toBe(true);
});

test('an edit saved on the device is never listed as unsaved', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const manager = managerFor(server.port, tokenOf(owner), {}, db);
  const lease = await openLive(manager, documentId, owner);
  await server.stop();
  await until(lease, (state) => state.kind === 'offline');

  lease.session.doc.getText('t').insert(0, 'saved');
  await vi.waitFor(async () => {
    expect(await waitingKinds(db)).toEqual(['content']);
  });

  expect(manager.unsavedDocuments()).toEqual([]);
});

test.each([
  [
    'the document closes',
    (_server: Watched, lease: ContentLease) => {
      lease.release();
      return Promise.resolve();
    },
  ],
  ['the connection drops', (server: Watched) => server.stop()],
])(
  'received changes are settled on this device when %s before they are checked',
  async (_, end) => {
    const server = await startServer();
    const documentId = await seedDocument(owner.id);
    await seedGrant(documentId, other.id, 'viewer');
    const db = newDatabase();
    const writer = await openLive(managerFor(server.port, tokenOf(owner)), documentId, owner);
    // The check after a received change is still a long way off.
    const askDelays = { again: [0, 50], afterChange: 50, afterReceived: 60_000 };
    const manager = managerFor(server.port, tokenOf(other), { askDelays }, db);
    const viewer = await openLive(manager, documentId, other);
    writer.session.doc.getText('t').insert(0, 'theirs');
    await vi.waitFor(() => {
      expect(text(viewer)).toBe('theirs');
    });

    await end(server, viewer);

    // Past the received rows: merging them, which drops their marks, can't make them wait.
    await vi.waitFor(async () => {
      const rows = db.table<{ i: number }, number>('$contents.doc_updates');
      const last = (await rows.where('k').equals(documentId).primaryKeys()).at(-1);
      expect(last).toBeDefined();
      expect((await recorded(db, documentId))[0]).toBe(last);
    });
  },
);

test('edits made offline stay waiting after the document closes', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const lease = await openLive(managerFor(server.port, tokenOf(owner), {}, db), documentId, owner);
  lease.session.doc.getText('t').insert(0, 'online');
  comments(lease).insert(0, 'online');
  const online = await untilRecorded(db, documentId);

  await server.stop();
  await until(lease, (state) => state.kind === 'offline');
  lease.session.doc.getText('t').insert(0, 'offline, ');
  comments(lease).insert(0, 'offline, ');
  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(true);
  await vi.waitFor(async () => {
    expect(await waitingKinds(db)).toEqual(['comments', 'content']);
  });
  expect(await recorded(db, documentId)).toEqual(online);
});

test('released before it has caught up, it stays open until the server has everything', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const lease = await openLive(managerFor(server.port, tokenOf(owner), {}, db), documentId, owner);
  await until(lease, isSettled);

  await dropSockets(server, lease);
  for (let i = 0; i < 20; i += 1) {
    lease.session.doc.getText('t').insert(i, String.fromCharCode(97 + i));
  }
  server.slow(20);
  const unsubscribe = lease.subscribe(() => {
    if (lease.getState().kind !== 'connected') return;
    unsubscribe();
    lease.release();
  });
  await vi.waitFor(
    () => {
      expect(lease.session.doc.isDestroyed).toBe(true);
    },
    { timeout: 10_000 },
  );
  expect(await serverText(server.port, documentId)).toBe('abcdefghijklmnopqrst');
  // The answer that let it close is recorded too.
  await vi.waitFor(async () => {
    expect(await waitingContent(db)).toEqual([]);
  });
});

test('what the server has failing to be recorded is logged, and the document still syncs', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const manager = managerFor(port, tokenOf(owner), {}, db);
  const lease = manager.acquire(documentId, owner.id);
  await Promise.all([lease.session.loaded, lease.comments.session.loaded]);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const failure = new Error('no transaction');
  const transaction = vi.spyOn(db, 'transaction').mockImplementation(() => {
    throw failure;
  });
  cleanups.push(() => {
    transaction.mockRestore();
    warn.mockRestore();
  });

  lease.setOnServer();
  manager.resume(owner.id);
  await until(lease, isSettled);
  await until(lease.comments, isSettled);
  for (const kind of ['content', 'comments']) {
    expect(warn).toHaveBeenCalledWith(
      `Recording what the server has of document ${kind} failed`,
      failure,
    );
  }
});

test('a record the browser cancels is only logged if the page outlives it', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const manager = managerFor(port, tokenOf(owner), {}, db);
  const lease = manager.acquire(documentId, owner.id);
  await Promise.all([lease.session.loaded, lease.comments.session.loaded]);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const warnUnless = vi.mocked(warnUnlessClosing).mockImplementation(() => {});
  const cancelled = new DOMException('Aborted', 'AbortError');
  const transaction = vi.spyOn(db, 'transaction').mockImplementation(() => {
    throw cancelled;
  });
  cleanups.push(() => {
    transaction.mockRestore();
    warnUnless.mockRestore();
    warn.mockRestore();
  });

  lease.setOnServer();
  manager.resume(owner.id);
  await until(lease, isSettled);
  await until(lease.comments, isSettled);
  for (const kind of ['content', 'comments']) {
    expect(warnUnless).toHaveBeenCalledWith(
      `Recording what the server has of document ${kind} failed`,
      cancelled,
    );
  }
  expect(warn).not.toHaveBeenCalled();
});

test('closing and deleting the database while the record is being written is quiet', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const manager = managerFor(port, tokenOf(owner), {}, db);
  const lease = manager.acquire(documentId, owner.id);
  await Promise.all([lease.session.loaded, lease.comments.session.loaded]);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanups.push(() => {
    warn.mockRestore();
  });
  // The answer that makes it synced has just started a record.
  const deleted = new Promise<void>((resolve, reject) => {
    const unsubscribe = lease.subscribe(() => {
      if (!isSynced(lease.getState())) return;
      unsubscribe();
      manager.closeAll();
      db.delete().then(resolve, reject);
    });
  });
  lease.setOnServer();
  manager.resume(owner.id);
  await deleted;
  // The database went away under a record, which is what would have been logged, in the
  // microtasks after it failed; a task later, it has been.
  const records = await Promise.allSettled(recordsStarted);
  expect(records.map(({ status }) => status)).toContain('rejected');
  await sleep(0);
  expect(warn).not.toHaveBeenCalled();
});

/** Shared locks as `navigator.locks` gives them, granted at once or when `grant` is called. */
function watchLocks(granted = true) {
  const requested: { name: string; mode: LockMode | undefined }[] = [];
  const held: string[] = [];
  let grant = () => {};
  const mayGrant = granted ? Promise.resolve() : new Promise<void>((resolve) => (grant = resolve));
  /** Each request, settled once its lock has been let go. */
  const requests: Promise<void>[] = [];
  const request = (name: string, options: LockOptions, callback: () => Promise<void>) => {
    requested.push({ name, mode: options.mode });
    const done = mayGrant.then(async () => {
      held.push(name);
      await callback();
      held.splice(held.indexOf(name), 1);
    });
    requests.push(done);
    return done;
  };
  const query = () => Promise.resolve({ held: held.map((name) => ({ name })), pending: [] });
  const locks = { request, query } as unknown as Pick<LockManager, 'request' | 'query'>;
  return { locks, requested, held, requests, grant: () => grant() };
}

test('a document opened for a screen holds its lock until it closes', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  const { locks, requested, held } = watchLocks();
  const manager = managerFor(server.port, tokenOf(owner), { locks, releaseGraceMs: 200 }, db);
  const lease = await openLive(manager, documentId, owner);
  await until(lease, isSettled);
  const name = `coauthor-open:${db.name}:${documentId}`;
  expect(held).toEqual([name]);

  // It lingers, with an edit the server won't take in before the grace period ends.
  server.slow(1000);
  lease.session.doc.getText('t').insert(0, 'on its way');
  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(false);
  const again = manager.acquire(documentId, owner.id);
  again.release();
  await Promise.resolve();
  expect(again.session.doc.isDestroyed).toBe(false);
  expect(held).toEqual([name]);

  await vi.waitFor(() => {
    expect(held).toEqual([]);
  });
  expect(again.session.doc.isDestroyed).toBe(true);
  expect(requested).toEqual([{ name, mode: 'shared' }]);
});

test.each([
  ['released', (_: ContentManager, lease: ContentLease) => lease.release()],
  ['discarded', (manager: ContentManager, _: ContentLease, id: string) => manager.discard(id)],
  ['closed with every other', (manager: ContentManager) => manager.closeAll()],
  ['closed for another user', (manager: ContentManager) => manager.resume(other.id)],
] as const)('a document %s lets go of its lock, granted or not', async (_, close) => {
  for (const granted of [true, false]) {
    const documentId = uuidv7();
    const { locks, held, requests, grant } = watchLocks(granted);
    // Never on the server, so nothing connects.
    const manager = managerFor(1, tokenOf(owner), { locks });
    const lease = manager.acquire(documentId, owner.id);
    expect(requests).toHaveLength(1);
    if (granted) {
      await vi.waitFor(() => {
        expect(held).toHaveLength(1);
      });
    }

    close(manager, lease, documentId);
    grant();
    await Promise.all(requests);
    expect(held).toEqual([]);
  }
});

// Uploading a closed document (background upload design, 5.8).

/** An uploader as the app starts it, on Node's own locks. Its interval never comes in a test. */
function uploaderFor(db: LocalDatabase, content: ContentManager): void {
  // Node doesn't say whether it is online.
  if (!('onLine' in navigator)) Object.defineProperty(navigator, 'onLine', { value: true });
  const uploader = startBackgroundUpload({
    db,
    content,
    locks: navigator.locks,
    events: new EventTarget(),
    intervalMs: 10_000_000,
  });
  cleanups.push(() => uploader?.stop());
}

/** What the server has is recorded too late for a document closed right after typing. */
const LATE_RECORD = {
  locks: navigator.locks,
  askDelays: { again: [0, 50], afterChange: 60_000, afterReceived: 50 },
};

test.each(['the tab that uploads', 'another tab'])(
  'closed right after typing in %s, a document is uploaded at once',
  async (tab) => {
    const server = await startServer();
    const documentId = await seedDocument(owner.id);
    const db = newDatabase();
    await putOnDevice(db, documentId, owner);
    const holder = managerFor(server.port, tokenOf(owner), LATE_RECORD, db);
    holder.resume(owner.id);
    uploaderFor(db, holder);
    let manager = holder;
    if (tab === 'another tab') {
      manager = managerFor(server.port, tokenOf(owner), LATE_RECORD, db);
      uploaderFor(db, manager);
    }
    const uploads = vi.spyOn(holder, 'uploadInBackground');
    const lease = await openLive(manager, documentId, owner);
    await until(lease, isSettled);
    lease.session.doc.getText('t').insert(0, 'just before closing');
    await vi.waitFor(async () => {
      expect(await waitingKinds(db)).toEqual(['content']);
    });

    lease.release();

    await vi.waitFor(
      async () => {
        expect(await waitingContent(db)).toEqual([]);
      },
      { timeout: 5000 },
    );
    expect(uploads).toHaveBeenCalledTimes(1);
  },
);

test('an upload that closes its own document tells nobody, so it starts no new round', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const { locks } = watchLocks();
  const { manager } = await deviceWithChanges(port, documentId, owner, { locks });
  // Closing it after writing has been told of.
  await sleep(0);
  const released = vi.fn<() => void>();
  manager.onReleased(released);

  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual(FINISHED);

  expect(manager.observe(documentId, owner.id)).toBeNull();
  // It has no lock to wait for, so it would have told within the microtasks before this.
  await sleep(0);
  expect(released).not.toHaveBeenCalled();
});

test('a document closing is told of once its lock is free', async () => {
  const { locks, held } = watchLocks();
  const db = newDatabase();
  const manager = managerFor(1, tokenOf(owner), { locks }, db);
  const heldThen: string[][] = [];
  manager.onReleased(() => heldThen.push([...held]));
  const documentId = uuidv7();
  const first = manager.acquire(documentId, owner.id);
  const second = manager.acquire(documentId, owner.id);
  await vi.waitFor(() => {
    expect(held).toHaveLength(1);
  });
  // A lease is left; and nobody closes these.
  first.release();
  manager.acquire(uuidv7(), owner.id);
  const discarded = uuidv7();
  manager.acquire(discarded, owner.id);
  manager.discard(discarded);

  second.release();

  await vi.waitFor(() => {
    expect(heldThen).toHaveLength(1);
  });
  expect(heldThen[0]).not.toContain(`coauthor-open:${db.name}:${documentId}`);
  manager.closeAll();
  await sleep(0);
  expect(heldThen).toHaveLength(1);
});

test('a document closing is told of only once what the server has is recorded', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const { locks, held, requests } = watchLocks();
  const db = newDatabase();
  const manager = managerFor(port, tokenOf(owner), { locks }, db);
  const lease = await openLive(manager, documentId, owner);
  let record = () => {};
  recordsHeldBack.until = new Promise((resolve) => (record = resolve));
  const recordedBefore = recordsStarted.length;
  lease.session.doc.getText('t').insert(0, 'on the server');
  await vi.waitFor(() => {
    expect(recordsStarted.length).toBeGreaterThan(recordedBefore);
  });
  await until(lease, isSettled);
  const events: string[] = [];
  manager.onReleased(() => events.push('told'));

  lease.release();
  await Promise.all(requests);
  expect(held).toEqual([]);
  // Waiting for the lock alone, it would have told within the microtasks before this.
  await sleep(0);
  events.push('recording');
  record();

  await vi.waitFor(() => {
    expect(events).toEqual(['recording', 'told']);
  });
  expect(await waitingContent(db)).toEqual([]);
});

/** Writes to a document that isn't connected yet, as when offline, and closes it again. */
async function writeOffline(
  manager: ContentManager,
  db: LocalDatabase,
  documentId: string,
  user: User,
  written: { content: string; comments: string },
): Promise<void> {
  const lease = manager.acquire(documentId, user.id);
  await Promise.all([lease.session.loaded, lease.comments.session.loaded]);
  lease.session.doc.getText('t').insert(0, written.content);
  comments(lease).insert(0, written.comments);
  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(true);
  await vi.waitFor(async () => {
    expect(await waitingKinds(db)).toEqual(['comments', 'content']);
  });
}

const BOTH = { content: 'written offline', comments: 'remarked offline' };
const FINISHED = { kind: 'finished', refused: [] };
const INTERRUPTED = { kind: 'interrupted' };

/** Makes `user` the device's user, with `documentId` on it: only then is it uploaded. */
async function putOnDevice(db: LocalDatabase, documentId: string, user: User): Promise<void> {
  await bindUser(db, user.id);
  await putDocument(db, { id: documentId });
}

/** A device of `user` with `BOTH` written offline to `documentId`, now closed, and resumed. */
async function deviceWithChanges(
  port: number,
  documentId: string,
  user: User,
  options: Parameters<typeof managerFor>[2] = {},
  getToken: () => Promise<string | null> = tokenOf(user),
) {
  const db = newDatabase();
  await putOnDevice(db, documentId, user);
  const manager = managerFor(port, getToken, options, db);
  await writeOffline(manager, db, documentId, user, BOTH);
  manager.resume(user.id);
  return { db, manager };
}

/** Resolves once an open document's content connection matches, without a lease on it. */
function untilOpen(
  manager: ContentManager,
  documentId: string,
  user: User,
  matches: (state: ConnectionState) => boolean,
) {
  const watch = manager.observe(documentId, user.id);
  if (watch === null) throw new Error('not open');
  return until({ getState: () => watch.getState() ?? { kind: 'waiting' } }, matches);
}

test('uploads content and comments written offline, then closes', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(server.port, documentId, owner);

  const upload = manager.uploadInBackground(documentId, owner.id);
  // Asked for again meanwhile, it is the same upload.
  expect(manager.uploadInBackground(documentId, owner.id)).toBe(upload);
  expect(await upload).toEqual(FINISHED);
  expect(await waitingContent(db)).toEqual([]);
  expect(manager.observe(documentId, owner.id)).toBeNull();
  expect(admittedTo(server)).toEqual(bothDocs(documentId, owner));
  await vi.waitFor(() => {
    expect(server.openSockets.size).toBe(0);
  });

  const reader = await openLive(managerFor(server.port, tokenOf(owner)), documentId, owner);
  expect([text(reader), comments(reader).toJSON()]).toEqual([BOTH.content, BOTH.comments]);
});

test('an upload finishes only once what the server has is recorded', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(port, documentId, owner);
  let record = () => {};
  recordsHeldBack.until = new Promise((resolve) => (record = resolve));

  const events: string[] = [];
  const upload = manager.uploadInBackground(documentId, owner.id).then((outcome) => {
    events.push('finished');
    return outcome;
  });
  const watch = manager.observe(documentId, owner.id);
  await vi.waitFor(() => {
    const settled = [watch?.getState(), watch?.getCommentsState()].every(
      (state) => state != null && isSettled(state),
    );
    expect(settled || events.length > 0).toBe(true);
  });
  events.push('recording');
  record();
  expect(await upload).toEqual(FINISHED);
  expect(events).toEqual(['recording', 'finished']);
  expect(await waitingContent(db)).toEqual([]);
});

test('nobody sees an upload', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const watching = await openLive(managerFor(port, tokenOf(other)), documentId, other);
  const seen: unknown[] = [];
  watching.presence.subscribe(() => {
    seen.push(...watching.presence.getStates().values());
  });

  const { manager } = await deviceWithChanges(port, documentId, owner);
  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual(FINISHED);
  await vi.waitFor(() => {
    expect(text(watching)).toBe(BOTH.content);
  });
  expect(seen).toEqual([]);

  // Opened for a screen, the same user does show, after anything the upload could have sent.
  const lease = await openLive(manager, documentId, owner);
  lease.presence.setLocalStateField('cursor', CURSOR);
  await seesPresence(watching, owner.id);
  expect([...watching.presence.getStates().keys()]).toEqual([lease.presence.clientId]);
});

test("a viewer's clean document finishes", async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'viewer');
  const writer = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  writer.session.doc.getText('t').insert(0, 'from the owner');
  await until(writer, isSettled);

  const db = newDatabase();
  await putOnDevice(db, documentId, other);
  const manager = managerFor(port, tokenOf(other), {}, db);
  manager.resume(other.id);
  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content', 'comments'],
  });
  expect(await waitingContent(db)).toEqual([]);
  expect((await recorded(db, documentId))[0]).toBeGreaterThan(0);
});

test("a commenter's comment uploads beside a refused content edit", async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'commenter');
  const { db, manager } = await deviceWithChanges(port, documentId, other);

  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content'],
  });
  expect(await waitingKinds(db)).toEqual(['content']);
  const reader = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  expect([text(reader), comments(reader).toJSON()]).toEqual(['', BOTH.comments]);
});

test('a document the user lost is refused, and keeps its content', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(port, documentId, other);

  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content', 'comments'],
  });
  expect(await waitingKinds(db)).toEqual(['comments', 'content']);
  const lease = manager.acquire(documentId, other.id);
  await Promise.all([lease.session.loaded, lease.comments.session.loaded]);
  expect([text(lease), comments(lease).toJSON()]).toEqual([BOTH.content, BOTH.comments]);
});

test('opened meanwhile, the screen shares the doc and is present; closed again, the upload finishes', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const watching = await openLive(
    managerFor(server.port, tokenOf(other), { presenceGraceMs: 0 }),
    documentId,
    other,
  );
  const { locks, held } = watchLocks();
  const { db, manager } = await deviceWithChanges(server.port, documentId, owner, { locks });
  await vi.waitFor(() => {
    expect(held).toEqual([]);
  });
  const answerComments = server.holdBack(`doc:${documentId}:comments`);

  const upload = manager.uploadInBackground(documentId, owner.id);
  await untilOpen(manager, documentId, owner, isSettled);
  // Only opening it for a screen tells the other tabs.
  expect(held).toEqual([]);
  const lease = manager.acquire(documentId, owner.id);
  expect(isSettled(lease.getState())).toBe(true);
  expect(text(lease)).toBe(BOTH.content);
  lease.presence.setLocalStateField('cursor', CURSOR);
  await seesPresence(watching, owner.id);

  lease.release();
  await seesNoPresence(watching, owner.id);
  expect(lease.presence.getLocalState()).toBeNull();
  expect(lease.session.doc.isDestroyed).toBe(false);

  answerComments();
  expect(await upload).toEqual(FINISHED);
  // Closing may wait for the answer to a last ask: that is the released document's grace period.
  await vi.waitFor(() => {
    expect(lease.session.doc.isDestroyed).toBe(true);
  });
  expect(await waitingContent(db)).toEqual([]);
  // One connection to each doc throughout.
  expect(server.admitted.filter(({ userId }) => userId === owner.id)).toHaveLength(2);
});

test('an upload that ends leaves the document open for its screen, and present', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const { manager } = await deviceWithChanges(port, documentId, owner);
  const upload = manager.uploadInBackground(documentId, owner.id);
  const lease = manager.acquire(documentId, owner.id);
  expect(await upload).toEqual(FINISHED);
  expect(lease.session.doc.isDestroyed).toBe(false);
  expect(lease.getState()).toMatchObject({ kind: 'connected', synced: true });
  expect(lease.presence.getLocalState()).toEqual({});
  lease.release();
  // Closing may wait for the answer to a last ask: that is the released document's grace period.
  await vi.waitFor(() => {
    expect(lease.session.doc.isDestroyed).toBe(true);
  });
});

test('an upload that starts while a released document lingers outlives its grace period, unseen', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(server.port, tokenOf(owner), { releaseGraceMs: 50 });
  const lease = await openLive(manager, documentId, owner);
  const answerComments = server.holdBack(`doc:${documentId}:comments`);
  comments(lease).insert(0, 'just before closing');
  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(false);

  const upload = manager.uploadInBackground(documentId, owner.id);
  // The grace period passing is what is tested, and nothing shows it.
  await sleep(150);
  expect(lease.session.doc.isDestroyed).toBe(false);
  expect(lease.presence.getLocalState()).toBeNull();
  answerComments();
  expect(await upload).toEqual(FINISHED);
  expect(lease.session.doc.isDestroyed).toBe(true);
});

test.each([
  [
    'a drop',
    (_: ContentManager, server: Watched) => {
      for (const socket of server.openSockets) socket.destroy();
    },
  ],
  ['a pause', (manager: ContentManager) => manager.pause()],
  ["another user's resume", (manager: ContentManager) => manager.resume(other.id)],
  ['discard', (manager: ContentManager, _: Watched, id: string) => manager.discard(id)],
  ['closeAll', (manager: ContentManager) => manager.closeAll()],
] as const)('%s interrupts an upload', async (_, interrupt) => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(server.port, documentId, owner);
  server.holdBack(`doc:${documentId}`);
  const upload = manager.uploadInBackground(documentId, owner.id);
  await untilOpen(manager, documentId, owner, (state) => state.kind === 'connected');

  interrupt(manager, server, documentId);
  expect(await upload).toEqual(INTERRUPTED);
  expect(manager.observe(documentId, owner.id)).toBeNull();
  expect(await waitingKinds(db)).toContain('content');
});

test('a pause before the content has loaded interrupts an upload too', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const { manager } = await deviceWithChanges(server.port, documentId, owner);
  const upload = manager.uploadInBackground(documentId, owner.id);
  manager.pause();
  expect(await upload).toEqual(INTERRUPTED);
  expect(manager.observe(documentId, owner.id)).toBeNull();
  expect(server.asked).toEqual([]);
});

test('paused mid-upload, the rest stays waiting and a later upload finishes it', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  await putOnDevice(db, documentId, owner);
  const manager = managerFor(server.port, tokenOf(owner), {}, db);
  const lease = await openLive(manager, documentId, owner);
  await until(lease, isSettled);
  // Edits made while the connection is down are sent, and acknowledged, one by one.
  await dropSockets(server, lease);
  for (let i = 0; i < 20; i += 1) {
    lease.session.doc.getText('t').insert(i, String.fromCharCode(97 + i));
  }
  server.slow(20);
  const upload = manager.uploadInBackground(documentId, owner.id);
  let highest = 0;
  const acknowledged = new Promise<void>((resolve) => {
    lease.subscribe(() => {
      const state = lease.getState();
      if (state.kind !== 'connected') return;
      if (state.unsyncedChanges < highest) resolve();
      highest = Math.max(highest, state.unsyncedChanges);
    });
  });
  lease.release();
  await acknowledged;
  manager.pause();
  expect(await upload).toEqual(INTERRUPTED);
  expect(lease.session.doc.isDestroyed).toBe(true);
  expect(await waitingKinds(db)).toContain('content');

  manager.resume(owner.id);
  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual(FINISHED);
  expect(await waitingContent(db)).toEqual([]);
  expect(await serverText(server.port, documentId)).toBe('abcdefghijklmnopqrst');
});

test('a server that only comes up later is no drop: the upload waits for it', async () => {
  const first = await startServer();
  await first.stop();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(first.port, documentId, owner);
  const upload = manager.uploadInBackground(documentId, owner.id);
  await untilOpen(manager, documentId, owner, (state) => state.kind === 'offline');
  await startServer(first.port);
  expect(await upload).toEqual(FINISHED);
  expect(await waitingContent(db)).toEqual([]);
});

test('an upload gives up after its time limit', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(
    port,
    documentId,
    owner,
    { uploadTimeoutMs: 100 },
    () => new Promise(() => {}),
  );
  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual(INTERRUPTED);
  expect(manager.observe(documentId, owner.id)).toBeNull();
  expect(await waitingKinds(db)).toEqual(['comments', 'content']);
});

test('without a token an upload is interrupted and asks the server nothing', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const { manager } = await deviceWithChanges(server.port, documentId, owner, {}, () =>
    Promise.resolve(null),
  );
  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual(INTERRUPTED);
  expect(manager.observe(documentId, owner.id)).toBeNull();
  expect(server.asked).toEqual([]);
});

test("content that can't load is unreadable; comments that can't load count as refused", async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(server.port, documentId, owner);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanups.push(() => {
    warn.mockRestore();
  });

  unloadable.add('content');
  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual({ kind: 'unreadable' });
  expect(manager.observe(documentId, owner.id)).toBeNull();
  expect(server.asked).toEqual([]);
  expect(warn).toHaveBeenCalledWith(expect.any(String), new Error('unreadable'));

  unloadable.clear();
  unloadable.add('comments');
  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual({
    kind: 'finished',
    refused: ['comments'],
  });
  expect(await waitingKinds(db)).toEqual(['comments']);
});

test('while paused, or for another user, an upload is interrupted at once and connects nothing', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(server.port, tokenOf(owner));
  const tryNow = async (user: User) => {
    const upload = manager.uploadInBackground(documentId, user.id);
    expect(manager.observe(documentId, user.id)).toBeNull();
    expect(await upload).toEqual(INTERRUPTED);
  };
  await tryNow(owner);
  manager.resume(owner.id);
  await tryNow(other);
  manager.pause();
  await tryNow(owner);
  expect(server.asked).toEqual([]);
  expect(server.openSockets.size).toBe(0);
});

test('a role raised mid-upload interrupts it and leaves no connection behind', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'commenter');
  const { manager } = await deviceWithChanges(server.port, documentId, other);
  server.holdBack(`doc:${documentId}:comments`);
  const upload = manager.uploadInBackground(documentId, other.id);
  await untilOpen(manager, documentId, other, isSynced);

  await setGrantRole(documentId, other.id, 'editor');
  expect(await upload).toEqual(INTERRUPTED);
  expect(manager.observe(documentId, other.id)).toBeNull();
  const askedBefore = server.asked.filter((name) => name.includes(documentId));

  // Anything left on the shared socket would ask ahead of the next document.
  const next = await seedDocument(other.id);
  await openLive(manager, next, other);
  expect(admittedTo(server)).toEqual(expect.arrayContaining(bothDocs(next, other)));
  expect(server.asked.filter((name) => name.includes(documentId))).toEqual(askedBefore);
});

test('starting an upload of an open document whose connections had paused doesn’t interrupt it', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  let token: string | null = null;
  const { db, manager } = await deviceWithChanges(port, documentId, owner, {}, () =>
    Promise.resolve(token),
  );
  const lease = manager.acquire(documentId, owner.id);
  lease.setOnServer();
  await until(lease, (state) => state.kind === 'paused');
  await until(lease.comments, (state) => state.kind === 'paused');

  token = owner.token;
  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual(FINISHED);
  expect(await waitingContent(db)).toEqual([]);
});

// Removed from the device while it opens for an upload (background upload design).

/** Every content row on the device, of any document. */
const contentRows = (db: LocalDatabase) => db.contents.toCollection().primaryKeys();

/** Signs out as another tab does, agreeing to lose what is in `documentId`. */
const clearDevice = (db: LocalDatabase, documentId: string, user: User) =>
  clearLocalData(db, user.id, {
    agreed: [{ documentId, setAside: false, refused: false }],
  });

/** Holds back the loading of `kind` until the result is called. */
function holdLoad(kind: 'content' | 'comments'): () => void {
  let letGo = () => {};
  heldBack.set(kind, new Promise((resolve) => (letGo = resolve)));
  return () => {
    letGo();
  };
}

/** Resolves once both rows are there, which opening a document adds before it loads them. */
const untilRowsAdded = (db: LocalDatabase, documentId: string) =>
  vi.waitFor(async () => {
    expect(await contentRows(db)).toEqual([documentId, `${documentId}:comments`]);
  });

test.each([
  ['leaving', leaveDocument],
  ['signing out', (db: LocalDatabase, id: string) => clearDevice(db, id, owner)],
] as const)(
  "%s during the uploader's last check leaves nothing behind, and nothing connects",
  async (_, remove) => {
    const server = await startServer();
    const documentId = await seedDocument(owner.id);
    const { db, manager } = await deviceWithChanges(server.port, documentId, owner);
    const upload = vi.spyOn(manager, 'uploadInBackground');
    // A round reads who is signed in as it starts, and again in its last check.
    const read = db.syncMeta.get.bind(db.syncMeta) as (key: string) => unknown;
    let reads = 0;
    let removed: Promise<void> | undefined;
    vi.spyOn(db.syncMeta, 'get').mockImplementation(((key: string) => {
      const result = read(key);
      reads += 1;
      if (reads === 2) removed = remove(db, documentId);
      return result;
    }) as typeof db.syncMeta.get);

    uploaderFor(db, manager);
    await vi.waitFor(() => {
      expect(upload).toHaveBeenCalledTimes(1);
    });

    expect.soft(await upload.mock.results[0]?.value).toEqual(INTERRUPTED);
    await removed;
    expect.soft(await contentRows(db)).toEqual([]);
    expect(manager.observe(documentId, owner.id)).toBeNull();
    expect(server.asked).toEqual([]);
  },
);

test.each(['content', 'comments'] as const)(
  'left with its %s still loading, an upload is interrupted, not unreadable',
  async (kind) => {
    const server = await startServer();
    const documentId = await seedDocument(owner.id);
    const { db, manager } = await deviceWithChanges(server.port, documentId, owner);
    const letGo = holdLoad(kind);
    const upload = manager.uploadInBackground(documentId, owner.id);
    await untilRowsAdded(db, documentId);

    await leaveDocument(db, documentId);
    letGo();

    expect(await upload).toEqual(INTERRUPTED);
    expect(await contentRows(db)).toEqual([]);
    expect(server.asked).toEqual([]);
  },
);

test.each([
  ['paused', (manager: ContentManager) => manager.pause()],
  ['discarded', (manager: ContentManager, id: string) => manager.discard(id)],
  ['closed with every other', (manager: ContentManager) => manager.closeAll()],
] as const)('an upload %s while it opens a removed document still clears it', async (_, close) => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(server.port, documentId, owner);
  await clearDevice(db, documentId, owner);

  const upload = manager.uploadInBackground(documentId, owner.id);
  close(manager, documentId);

  expect(await upload).toEqual(INTERRUPTED);
  // Its rows may still be on their way in: a write asked for now comes after them, and the check
  // after that one.
  await db.transaction('rw', db.contents, () => db.contents.count());
  await vi.waitFor(async () => {
    expect(await contentRows(db)).toEqual([]);
  });
  expect(server.asked).toEqual([]);
});

test("an upload that outlives a change of user leaves the new user's content alone", async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(server.port, documentId, owner);
  const letGo = holdLoad('comments');
  const upload = manager.uploadInBackground(documentId, owner.id);
  await untilRowsAdded(db, documentId);

  // In another tab: the document is shared with the new user too, who has written in it.
  await clearDevice(db, documentId, owner);
  await putOnDevice(db, documentId, other);
  const theirs = new Y.Doc();
  theirs.getText('t').insert(0, 'theirs');
  await saveContent(db, documentId, theirs);
  letGo();

  expect(await upload).toEqual(INTERRUPTED);
  expect(server.asked).toEqual([]);
  expect(await waitingKinds(db)).toEqual(['content']);
  const lease = managerFor(1, tokenOf(other), {}, db).acquire(documentId, other.id);
  await lease.session.loaded;
  expect(text(lease)).toBe('theirs');
});

test.each([
  ['', () => {}],
  [
    ', and the upload is interrupted',
    (manager: ContentManager) => {
      manager.pause();
      manager.resume(owner.id);
    },
  ],
] as const)(
  'opened for a screen during the check%s, a document connects after it, with its content',
  async (_, interrupt) => {
    const server = await startServer();
    const documentId = await seedDocument(owner.id);
    const { db, manager } = await deviceWithChanges(server.port, documentId, owner);
    const letGo = holdLoad('comments');
    const upload = manager.uploadInBackground(documentId, owner.id);
    const lease = manager.acquire(documentId, owner.id);
    lease.setOnServer();
    interrupt(manager);
    await lease.session.loaded;
    // Loaded, a document opened for a screen alone would connect now.
    await sleep(100);
    expect(server.asked).toEqual([]);
    expect(lease.getState()).toEqual({ kind: 'waiting' });
    lease.session.doc.getText('t').insert(0, 'during the check, ');

    letGo();

    await until(lease, isSettled);
    await until(lease.comments, isSettled);
    await upload;
    expect(lease.session.doc.isDestroyed).toBe(false);
    expect([text(lease), comments(lease).toJSON()]).toEqual([
      `during the check, ${BOTH.content}`,
      BOTH.comments,
    ]);
    await vi.waitFor(
      async () => {
        expect(await waitingContent(db)).toEqual([]);
      },
      { timeout: 5000 },
    );
    expect(await serverText(server.port, documentId)).toBe(`during the check, ${BOTH.content}`);
  },
);

test('removed while a screen has it open, then shared again, a document opens afresh', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(server.port, documentId, owner);
  const letGo = holdLoad('comments');
  const upload = manager.uploadInBackground(documentId, owner.id);
  const stale = manager.acquire(documentId, owner.id);
  stale.setOnServer();
  await untilRowsAdded(db, documentId);
  await leaveDocument(db, documentId);
  letGo();
  expect(await upload).toEqual(INTERRUPTED);
  expect(await contentRows(db)).toEqual([]);
  expect(server.asked).toEqual([]);

  heldBack.clear();
  await putDocument(db, { id: documentId });
  const lease = await openLive(manager, documentId, owner);
  expect(lease.session.doc).not.toBe(stale.session.doc);
  lease.session.doc.getText('t').insert(0, 'again');
  await vi.waitFor(async () => {
    expect(await contentRows(db)).toHaveLength(2);
  });
  await until(lease, isSettled);
});

test('a check that fails interrupts the upload, clears nothing, and lets a screen connect', async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const { db, manager } = await deviceWithChanges(server.port, documentId, owner);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const read = vi.spyOn(db.documents, 'get').mockRejectedValue(new Error('no read'));
  cleanups.push(() => {
    warn.mockRestore();
  });

  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual(INTERRUPTED);
  expect(manager.observe(documentId, owner.id)).toBeNull();
  expect(await waitingKinds(db)).toEqual(['comments', 'content']);
  expect(server.asked).toEqual([]);
  expect(warn).toHaveBeenCalledWith(expect.any(String), new Error('no read'));

  const upload = manager.uploadInBackground(documentId, owner.id);
  const lease = manager.acquire(documentId, owner.id);
  lease.setOnServer();
  expect(await upload).toEqual(INTERRUPTED);
  await until(lease, isSettled);
  expect(text(lease)).toBe(BOTH.content);
  read.mockRestore();
});

// Edits the server refused, because the role was lowered (refused edits design).

const fragment = (lease: Pick<ContentLease, 'session'>) =>
  lease.session.doc.getXmlFragment(CONTENT_FIELD);

/** Adds a paragraph, as content an editor would show: only that is compared and set aside. */
function write(lease: Pick<ContentLease, 'session'>, words: string): void {
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(words)]);
  fragment(lease).push([paragraph]);
}

const paragraphs = (lease: Pick<ContentLease, 'session'>) =>
  fragment(lease)
    .toArray()
    .map((block) => (block as Y.XmlElement).toJSON().replace(/<[^>]*>/g, ''));

/** Starts a thread, about nothing that has to be there. */
function remark(lease: ContentLease, user: User, body: string): void {
  createThread(lease.comments.session.doc, {
    id: uuidv7(),
    commentId: uuidv7(),
    authorId: user.id,
    body,
    anchor: [1, 0, 1],
    quote: 'k',
  });
}

const remarks = (lease: ContentLease) =>
  readThreads(lease.comments.session.doc).flatMap((thread) =>
    thread.comments.map((comment) => comment.body),
  );

/** Calls `heard` when the document closes because it was reset. */
function hearReplaced(lease: ContentLease) {
  const heard = vi.fn();
  lease.onReplaced(heard);
  return heard;
}

const untilHeard = (heard: ReturnType<typeof vi.fn>) =>
  vi.waitFor(
    () => {
      expect(heard).toHaveBeenCalled();
    },
    { timeout: 10_000 },
  );

/** Opens it again, as the screen does; what is stored is in its docs. */
async function reopen(manager: ContentManager, documentId: string, user: User) {
  const lease = manager.acquire(documentId, user.id);
  await Promise.all([lease.session.loaded, lease.comments.session.loaded]);
  return lease;
}

/** The device's own rows of a document and of `user`'s role on it, as a sync leaves them. */
async function rowsFor(db: LocalDatabase, documentId: string, user: User, role: Role) {
  await bindUser(db, user.id);
  await putDocument(db, { id: documentId });
  await putGrant(db, documentId, user.id, role);
}

/**
 * A document of the owner's that says "kept", and `other`'s device with it open, paused, and
 * knowing `role`, which is the server's too.
 */
async function sharedDocument(
  port: number,
  role: 'editor' | 'commenter' = 'editor',
  options: Parameters<typeof managerFor>[2] = {},
) {
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, role);
  const writer = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  write(writer, 'kept');
  await until(writer, isSettled);
  const db = newDatabase();
  await rowsFor(db, documentId, other, role);
  const manager = managerFor(port, tokenOf(other), options, db);
  const lease = await openLive(manager, documentId, other);
  await vi.waitFor(() => {
    expect(paragraphs(lease)).toEqual(['kept']);
  });
  manager.pause();
  return { documentId, writer, db, manager, lease };
}

/** Lowers `other`'s role on the server, and unless `onServerOnly`, on the device. */
async function lower(db: LocalDatabase, documentId: string, role: 'commenter' | 'viewer') {
  await setGrantRole(documentId, other.id, role);
  await putGrant(db, documentId, other.id, role);
}

/** How often anyone asked the server for a document's content or comments. */
const timesAsked = (server: Watched, documentId: string) =>
  server.asked.filter((name) => name.includes(documentId)).length;

/**
 * Resolves once a document that must reset has, on the same manager and after `documentId` was
 * found read-only: by then that one would have asked the server too.
 */
async function anotherResets(
  manager: ContentManager,
  db: LocalDatabase,
  user: User,
  from: User,
): Promise<void> {
  const documentId = await seedDocument(from.id);
  await seedGrant(documentId, user.id, 'viewer');
  await rowsFor(db, documentId, user, 'viewer');
  const lease = await reopen(manager, documentId, user);
  const heard = hearReplaced(lease);
  // Comments, which reset in an outdated app too.
  remark(lease, user, 'refused');
  lease.setOnServer();
  await untilHeard(heard);
}

test.each(['viewer', 'commenter'] as const)(
  'an open document resets when the role is lowered to %s',
  async (role) => {
    const { port } = await startServer();
    const { documentId, writer, db, manager, lease } = await sharedDocument(port);
    const heard = hearReplaced(lease);
    write(lease, 'refused');
    await lower(db, documentId, role);

    manager.resume(other.id);
    await untilHeard(heard);

    expect(lease.session.doc.isDestroyed).toBe(true);
    const again = await reopen(manager, documentId, other);
    expect(paragraphs(again)).toEqual(['kept']);
    expect(await db.refusedEdits.toArray()).toMatchObject([
      { documentId, kind: 'content', role, copy: expect.any(Uint8Array) as unknown },
    ]);
    expect(await waitingContent(db)).toEqual([]);
    again.setOnServer();
    await until(again, isSynced);
    expect(paragraphs(writer)).toEqual(['kept']);
    expect(heard).toHaveBeenCalledTimes(1);
  },
);

test('a commenter made viewer loses only the comments', async () => {
  const { port } = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(port, 'commenter');
  const heard = hearReplaced(lease);
  remark(lease, other, 'refused');
  await lower(db, documentId, 'viewer');

  manager.resume(other.id);
  await untilHeard(heard);

  const again = await reopen(manager, documentId, other);
  expect(remarks(again)).toEqual([]);
  expect(paragraphs(again)).toEqual(['kept']);
  expect((await contentStamp(db, documentId)).replacement).toBe(0);
  expect(await db.refusedEdits.toArray()).toMatchObject([
    { documentId, kind: 'comments', role: 'viewer', copy: null, comments: 1 },
  ]);
});

test('a viewer with both refused loses both, one after the other', async () => {
  const { port } = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(port);
  write(lease, 'refused');
  remark(lease, other, 'refused');
  await lower(db, documentId, 'viewer');
  const first = hearReplaced(lease);

  manager.resume(other.id);
  await untilHeard(first);
  const second = await reopen(manager, documentId, other);
  const heard = hearReplaced(second);
  second.setOnServer();
  await untilHeard(heard);

  const again = await reopen(manager, documentId, other);
  expect([paragraphs(again), remarks(again)]).toEqual([['kept'], []]);
  expect((await db.refusedEdits.toArray()).map(({ kind }) => kind).sort()).toEqual([
    'comments',
    'content',
  ]);
});

test('nothing resets until this device has the role', async () => {
  const server = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(server.port);
  const heard = hearReplaced(lease);
  write(lease, 'refused');
  await setGrantRole(documentId, other.id, 'viewer');

  manager.resume(other.id);
  await until(lease, (state) => isSynced(state) && state.kind === 'connected' && state.readOnly);
  await until(lease.comments, isSynced);
  const asked = timesAsked(server, documentId);
  await anotherResets(manager, db, other, owner);
  expect(timesAsked(server, documentId)).toBe(asked);
  expect(paragraphs(lease)).toEqual(['kept', 'refused']);
  expect(heard).not.toHaveBeenCalled();

  await putGrant(db, documentId, other.id, 'viewer');
  await untilHeard(heard);
  expect(paragraphs(await reopen(manager, documentId, other))).toEqual(['kept']);
});

test('demoted while connected, then edited after reopening offline, it resets', async () => {
  const { port } = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(port);
  manager.resume(other.id);
  await until(lease, isSynced);
  await setGrantRole(documentId, other.id, 'viewer');
  await until(lease, (state) => state.kind === 'connected' && state.readOnly);
  manager.closeAll();

  // The app starts again, offline, before the new role has arrived.
  const restarted = managerFor(port, tokenOf(other), {}, db);
  const reopened = await reopen(restarted, documentId, other);
  const heard = hearReplaced(reopened);
  write(reopened, 'refused');
  reopened.setOnServer();
  restarted.resume(other.id);
  await until(reopened, isSynced);
  await putGrant(db, documentId, other.id, 'viewer');

  await untilHeard(heard);
  expect(paragraphs(await reopen(restarted, documentId, other))).toEqual(['kept']);
  expect(await db.refusedEdits.count()).toBe(1);
});

test('raised after a reset, nothing lands', async () => {
  const { port } = await startServer();
  const { documentId, writer, db, manager, lease } = await sharedDocument(port);
  const heard = hearReplaced(lease);
  write(lease, 'refused');
  await lower(db, documentId, 'viewer');
  manager.resume(other.id);
  await untilHeard(heard);

  await setGrantRole(documentId, other.id, 'editor');
  await putGrant(db, documentId, other.id, 'editor');
  const again = await reopen(manager, documentId, other);
  again.setOnServer();
  await until(again, (state) => isSettled(state) && state.kind === 'connected' && !state.readOnly);
  // After anything the reopened document could have sent.
  write(again, 'allowed');
  await vi.waitFor(() => {
    expect(paragraphs(writer)).toContain('allowed');
  });
  expect(paragraphs(writer)).toEqual(['kept', 'allowed']);
});

test("an owner's document in Trash is left alone", async () => {
  const server = await startServer();
  const documentId = await seedDocument(owner.id);
  const db = newDatabase();
  await rowsFor(db, documentId, owner, 'owner');
  const manager = managerFor(server.port, tokenOf(owner), {}, db);
  const lease = await openLive(manager, documentId, owner);
  manager.pause();
  write(lease, 'still wanted');
  await trashDocument(documentId);

  const asked = timesAsked(server, documentId);
  manager.resume(owner.id);
  await until(lease, (state) => isSynced(state) && state.kind === 'connected' && state.readOnly);
  await until(lease.comments, isSynced);
  await anotherResets(manager, db, owner, other);

  // Once for each doc, and for no reset.
  expect(timesAsked(server, documentId)).toBe(asked + 2);
  expect(paragraphs(lease)).toEqual(['still wanted']);
  expect(lease.session.doc.isDestroyed).toBe(false);
});

test('an outdated app is left alone', async () => {
  const server = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(server.port, 'editor', {
    schemaVersion: 0,
    outdated: createOutdatedStore({
      storage: memoryStorage(),
      window: undefined,
      schemaVersion: 0,
    }),
  });
  write(lease, 'waits for the update');
  await lower(db, documentId, 'viewer');

  const asked = timesAsked(server, documentId);
  manager.resume(other.id);
  await until(lease, isSynced);
  await until(lease.comments, isSynced);
  await anotherResets(manager, db, other, owner);

  // Once for each doc, and for no reset.
  expect(timesAsked(server, documentId)).toBe(asked + 2);
  expect(paragraphs(lease)).toEqual(['kept', 'waits for the update']);
  expect(lease.session.doc.isDestroyed).toBe(false);
});

test('it finishes while someone else types without pausing', async () => {
  const { port } = await startServer();
  const { documentId, writer, db, manager, lease } = await sharedDocument(port);
  const heard = hearReplaced(lease);
  write(lease, 'refused');
  await lower(db, documentId, 'viewer');
  const stop = typeSteadily(writer);
  // The server has some of it before the reset, which nothing else makes sure of.
  const watching = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  await untilReceived(watching, 1);

  manager.resume(other.id);
  await untilHeard(heard);
  const again = await reopen(manager, documentId, other);
  // What they had typed by the time of the reset, as stored, before it connects.
  expect(text(again)).not.toBe('');
  again.setOnServer();
  await untilReceived(again, 10);
  stop();
  write(writer, 'latest');
  await vi.waitFor(() => {
    expect(paragraphs(again)).toEqual(['kept', 'latest']);
    expect(text(again)).toBe(text(writer));
  });
  expect(await db.refusedEdits.count()).toBe(1);
});

test('losing the connection during the fetch changes nothing, and it resets after reconnecting', async () => {
  const server = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(server.port);
  const heard = hearReplaced(lease);
  write(lease, 'refused');
  await setGrantRole(documentId, other.id, 'viewer');
  manager.resume(other.id);
  await until(lease, isSynced);
  await until(lease.comments, isSynced);

  const letGo = server.holdBack(`doc:${documentId}`);
  const asked = timesAsked(server, documentId);
  await putGrant(db, documentId, other.id, 'viewer');
  await vi.waitFor(() => {
    expect(timesAsked(server, documentId)).toBe(asked + 1);
  });
  await dropSockets(server, lease);
  expect(paragraphs(lease)).toEqual(['kept', 'refused']);
  expect(await waitingKinds(db)).toEqual(['content']);
  expect(await db.refusedEdits.count()).toBe(0);
  expect(heard).not.toHaveBeenCalled();

  letGo();
  await untilHeard(heard);
  expect(paragraphs(await reopen(manager, documentId, other))).toEqual(['kept']);
});

/** Makes recording what was refused fail, and so the reset with it, until the result is called. */
function failResets(db: LocalDatabase) {
  const fail = vi.fn(() => {
    throw new Error('full');
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  db.refusedEdits.hook('creating', fail);
  const stop = () => {
    db.refusedEdits.hook('creating').unsubscribe(fail);
    warn.mockRestore();
  };
  cleanups.push(stop);
  return { fail, stop };
}

test('a reset that failed is tried again by itself', async () => {
  const { port } = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(port, 'editor', {
    resetRetryMs: 50,
  });
  const heard = hearReplaced(lease);
  const states: string[] = [];
  write(lease, 'refused');
  await lower(db, documentId, 'viewer');
  const { fail, stop } = failResets(db);

  manager.resume(other.id);
  await vi.waitFor(
    () => {
      expect(fail.mock.calls.length).toBeGreaterThan(1);
    },
    { timeout: 5000 },
  );
  expect(paragraphs(lease)).toEqual(['kept', 'refused']);
  lease.subscribe(() => states.push(lease.getState().kind));
  stop();

  await untilHeard(heard);
  // Without a reconnect.
  expect(states.filter((kind) => kind !== 'connected' && kind !== 'paused')).toEqual([]);
  expect(await db.refusedEdits.count()).toBe(1);
});

test('another tab reopens too', async () => {
  const { port } = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(port);
  const otherDb = createLocalDatabase(db.name);
  const otherManager = managerFor(port, tokenOf(other), {}, otherDb);
  const otherLease = await reopen(otherManager, documentId, other);
  // Before the other tab deletes the database they share.
  cleanups.push(() => {
    manager.closeAll();
    db.close();
  });
  otherLease.setOnServer();
  const heard = [hearReplaced(lease), hearReplaced(otherLease)];
  write(lease, 'refused');
  await vi.waitFor(() => {
    expect(paragraphs(otherLease)).toEqual(['kept', 'refused']);
  });
  await lower(db, documentId, 'viewer');

  manager.resume(other.id);
  otherManager.resume(other.id);
  for (const each of heard) await untilHeard(each);

  expect(paragraphs(await reopen(manager, documentId, other))).toEqual(['kept']);
  expect(paragraphs(await reopen(otherManager, documentId, other))).toEqual(['kept']);
  expect(heard.map((each) => each.mock.calls.length)).toEqual([1, 1]);
  expect(await db.refusedEdits.count()).toBe(1);
});

/** Does `edit`, which the full device can't save. Returns what makes room. */
async function failToSave(db: LocalDatabase, manager: ContentManager, edit: () => void) {
  const makeRoom = fillDevice(db);
  edit();
  await vi.waitFor(() => {
    expect(manager.unsavedDocuments()).toHaveLength(1);
  });
  return makeRoom;
}

/** Resolves once `manager` has tried again, so that one try has ended without a reset. */
const untilTriedTwice = (request: { mock: { calls: unknown[][] } }) =>
  vi.waitFor(
    () => {
      const tries = request.mock.calls.filter(([name]) =>
        String(name).startsWith('coauthor-reset:'),
      );
      expect(tries.length).toBeGreaterThan(1);
    },
    { timeout: 10_000 },
  );

/**
 * `other`'s device with a document open in two tabs, both paused and showing "refused", which is
 * saved. The first tab, and perhaps the second, has an edit too that the full device can't save. The
 * role has been lowered to viewer.
 */
async function twoTabs({ bothUnsaved = false } = {}) {
  const { port } = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(port, 'editor', {
    resetRetryMs: 50,
  });
  const otherDb = createLocalDatabase(db.name);
  const query = vi.fn(() => navigator.locks.query());
  const request = navigator.locks.request.bind(navigator.locks);
  const otherManager = managerFor(
    port,
    tokenOf(other),
    { resetRetryMs: 50, locks: { request, query } },
    otherDb,
  );
  const otherLease = await reopen(otherManager, documentId, other);
  // Before the other tab deletes the database they share.
  cleanups.push(() => {
    manager.closeAll();
    db.close();
  });
  otherLease.setOnServer();
  const heard = { first: hearReplaced(lease), second: hearReplaced(otherLease) };
  write(lease, 'refused');
  await vi.waitFor(() => {
    expect(paragraphs(otherLease)).toEqual(['kept', 'refused']);
  });
  const makeRoom = await failToSave(db, manager, () => {
    write(lease, 'unsaved');
  });
  const makeOtherRoom = bothUnsaved
    ? await failToSave(otherDb, otherManager, () => {
        write(otherLease, 'other edit');
      })
    : () => undefined;
  await lower(db, documentId, 'viewer');
  return {
    db,
    documentId,
    first: { manager, heard: heard.first, makeRoom },
    second: { manager: otherManager, heard: heard.second, makeRoom: makeOtherRoom, query },
  };
}

test("the copy has an edit that another tab couldn't save", async () => {
  const { db, documentId, first, second } = await twoTabs();
  // The tab without the edit gets there first, and either waits or, wrongly, resets.
  second.manager.resume(other.id);
  await vi.waitFor(
    () => {
      const did = second.query.mock.calls.length + second.heard.mock.calls.length;
      expect(did).toBeGreaterThan(0);
    },
    { timeout: 10_000 },
  );
  first.makeRoom();
  first.manager.resume(other.id);
  await untilHeard(first.heard);
  await untilHeard(second.heard);

  const records = await db.refusedEdits.toArray();
  expect(records).toHaveLength(1);
  const copy = decodeCopy(records[0]?.copy ?? new Uint8Array());
  expect(copy.getXmlFragment(CONTENT_FIELD).toJSON()).toContain('unsaved');
  for (const { manager } of [first, second]) {
    expect(paragraphs(await reopen(manager, documentId, other))).toEqual(['kept']);
  }
});

test('once the tab with the edit has closed, the other resets', async () => {
  const { db, first, second } = await twoTabs();
  second.manager.resume(other.id);
  // By the second try, the first has ended without a reset.
  await vi.waitFor(
    () => {
      expect(second.query.mock.calls.length).toBeGreaterThan(1);
    },
    { timeout: 10_000 },
  );
  expect(second.heard).not.toHaveBeenCalled();
  first.manager.closeAll();
  await untilHeard(second.heard);
  expect(await db.refusedEdits.count()).toBe(1);
});

test('two tabs that both have such edits both end up in the copy', async () => {
  const { db, first, second } = await twoTabs({ bothUnsaved: true });
  first.manager.resume(other.id);
  second.manager.resume(other.id);
  first.makeRoom();
  second.makeRoom();
  await untilHeard(first.heard);
  await untilHeard(second.heard);
  const records = await db.refusedEdits.toArray();
  expect(records).toHaveLength(1);
  const copy = decodeCopy(records[0]?.copy ?? new Uint8Array());
  const shown = copy.getXmlFragment(CONTENT_FIELD).toJSON();
  expect(shown).toContain('unsaved');
  expect(shown).toContain('other edit');
});

test('while the device stays full, neither doc is reset', async () => {
  const { port } = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(port, 'editor', {
    resetRetryMs: 50,
  });
  const heard = hearReplaced(lease);
  write(lease, 'refused');
  remark(lease, other, 'refused too');
  const makeRoom = await failToSave(db, manager, () => {
    write(lease, 'unsaved');
  });
  await lower(db, documentId, 'viewer');
  const request = vi.spyOn(navigator.locks, 'request');
  cleanups.push(() => {
    request.mockRestore();
  });

  manager.resume(other.id);
  await untilTriedTwice(request);
  expect(heard).not.toHaveBeenCalled();
  expect(paragraphs(lease)).toEqual(['kept', 'refused', 'unsaved']);
  expect(await db.refusedEdits.count()).toBe(0);

  makeRoom();
  await untilHeard(heard);
  // Either doc may be first. The other is reset in the document opened next.
  const again = await reopen(manager, documentId, other);
  again.setOnServer();
  await vi.waitFor(
    async () => {
      expect(await db.refusedEdits.count()).toBe(2);
    },
    { timeout: 10_000 },
  );
  const records = await db.refusedEdits.toArray();
  expect(records.find(({ kind }) => kind === 'comments')?.comments).toBe(1);
  const content = records.find(({ kind }) => kind === 'content');
  const copy = decodeCopy(content?.copy ?? new Uint8Array());
  expect(copy.getXmlFragment(CONTENT_FIELD).toJSON()).toContain('unsaved');
});

test("a comment that fails to save just before the swap isn't lost", async () => {
  const { port } = await startServer();
  let queries = 0;
  let beforeSwap = () => Promise.resolve();
  const locks = {
    request: navigator.locks.request.bind(navigator.locks),
    query: async () => {
      const answer = await navigator.locks.query();
      queries += 1;
      // The second look for other tabs is the last thing before the swap.
      if (queries === 2) await beforeSwap();
      return answer;
    },
  };
  const { documentId, db, manager, lease } = await sharedDocument(port, 'editor', {
    resetRetryMs: 50,
    locks,
  });
  const heard = hearReplaced(lease);
  write(lease, 'refused');
  const rows = db.table('$contents.doc_updates');
  const add = rows.add.bind(rows);
  let makeRoom = () => {};
  beforeSwap = async () => {
    makeRoom = await failToSave(db, manager, () => {
      remark(lease, other, 'mine');
    });
    // Room for the swap, though still not for the comment.
    vi.spyOn(rows, 'add').mockImplementation(((row: { k: string }) =>
      row.k === `${documentId}:comments`
        ? Promise.reject(new DOMException('Full', 'QuotaExceededError'))
        : add(row)) as never);
  };
  await lower(db, documentId, 'viewer');
  const request = vi.spyOn(locks, 'request');

  manager.resume(other.id);
  await untilTriedTwice(request);
  expect(heard).not.toHaveBeenCalled();
  makeRoom();
  await untilHeard(heard);
  const again = await reopen(manager, documentId, other);
  again.setOnServer();
  await vi.waitFor(
    async () => {
      const records = await db.refusedEdits.toArray();
      expect(records.find(({ kind }) => kind === 'comments')?.comments).toBe(1);
    },
    { timeout: 10_000 },
  );
});

test("a viewer's comment that couldn't be saved is in the notice", async () => {
  const { port } = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(port, 'editor', {
    resetRetryMs: 50,
  });
  const heard = hearReplaced(lease);
  write(lease, 'refused');
  const makeRoom = await failToSave(db, manager, () => {
    remark(lease, other, 'mine');
  });
  await lower(db, documentId, 'viewer');

  manager.resume(other.id);
  makeRoom();
  await untilHeard(heard);
  // The comments are reset in the document opened next.
  const again = await reopen(manager, documentId, other);
  again.setOnServer();
  await vi.waitFor(
    async () => {
      const records = await db.refusedEdits.toArray();
      expect(records.map(({ kind, comments }) => [kind, comments])).toEqual(
        expect.arrayContaining([['comments', 1]]),
      );
    },
    { timeout: 10_000 },
  );
});

test("a commenter's comment that couldn't be saved outlasts the reset", async () => {
  const server = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(server.port, 'editor', {
    resetRetryMs: 50,
  });
  const heard = hearReplaced(lease);
  write(lease, 'refused');
  const makeRoom = await failToSave(db, manager, () => {
    remark(lease, other, 'mine');
  });
  await lower(db, documentId, 'commenter');
  const letGo = server.holdBack(`doc:${documentId}:comments`);
  const request = vi.spyOn(navigator.locks, 'request');
  cleanups.push(() => {
    request.mockRestore();
  });

  manager.resume(other.id);
  await untilTriedTwice(request);
  expect(heard).not.toHaveBeenCalled();

  // Saved on the device, it needn't wait for the server.
  makeRoom();
  await untilHeard(heard);
  letGo();
  const again = await reopen(manager, documentId, other);
  again.setOnServer();
  await vi.waitFor(() => {
    expect(remarks(again)).toHaveLength(1);
  });
  expect(paragraphs(again)).toEqual(['kept']);
});

test('replaced while it is still loading, a document closes and says so', async () => {
  const documentId = uuidv7();
  const db = newDatabase();
  const manager = managerFor(1, tokenOf(other), {}, db);
  // Loaded before, so its old content is in the way.
  const before = await reopen(manager, documentId, other);
  const loading = managerFor(1, tokenOf(other), {}, db).acquire(documentId, other.id);
  const heard = hearReplaced(loading);
  const server = new Y.Doc();
  await replaceContent(db, documentId, server);
  server.destroy();
  await untilHeard(heard);
  expect(loading.session.doc.isDestroyed).toBe(true);
  expect(before.session.doc.isDestroyed).toBe(true);
});

/** `other`'s device with a closed document they were made `role` of, and their edits to it. */
async function closedDocument(port: number, role: 'commenter' | 'viewer') {
  const { documentId, writer, db, manager, lease } = await sharedDocument(port);
  write(lease, 'refused');
  remark(lease, other, 'remarked');
  lease.release();
  await vi.waitFor(async () => {
    expect(await waitingKinds(db)).toEqual(['comments', 'content']);
  });
  await lower(db, documentId, role);
  manager.resume(other.id);
  return { documentId, writer, db, manager };
}

test('a background upload resets a closed document', async () => {
  const { port } = await startServer();
  const { documentId, writer, db, manager } = await closedDocument(port, 'commenter');

  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content'],
  });

  expect(await waitingContent(db)).toEqual([]);
  expect(await db.refusedEdits.toArray()).toMatchObject([{ kind: 'content', role: 'commenter' }]);
  await vi.waitFor(() => {
    expect(remarks(writer)).toEqual(['remarked']);
  });
  const again = await reopen(manager, documentId, other);
  expect([paragraphs(again), remarks(again)]).toEqual([['kept'], ['remarked']]);
});

test('with both refused, the comments are left for the next round', async () => {
  const { port } = await startServer();
  const { documentId, db, manager } = await closedDocument(port, 'viewer');

  // Without the comments: the uploader would remember them as refused, and leave them be.
  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content'],
  });
  expect(await waitingKinds(db)).toEqual(['comments']);
  await vi.waitFor(() => {
    expect(manager.observe(documentId, other.id)).toBeNull();
  });

  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content', 'comments'],
  });
  expect(await waitingContent(db)).toEqual([]);
  expect((await db.refusedEdits.toArray()).map(({ kind }) => kind).sort()).toEqual([
    'comments',
    'content',
  ]);
});

test('a background reset that failed is tried in the next round', async () => {
  const { port } = await startServer();
  const { documentId, db, manager } = await closedDocument(port, 'commenter');
  const { stop } = failResets(db);

  expect(await manager.uploadInBackground(documentId, other.id)).toEqual(INTERRUPTED);
  expect(await waitingKinds(db)).toEqual(['content']);

  stop();
  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content'],
  });
  expect(await waitingContent(db)).toEqual([]);
  expect(await db.refusedEdits.count()).toBe(1);
});

/**
 * Writes "refused" and a comment on it. Returns what the comment names: the letters, which nobody
 * else will ever have.
 */
function writeWithComment(lease: ContentLease): Anchor {
  write(lease, 'refused');
  const { doc } = lease.session;
  // The letters are the last thing this client wrote.
  const clock = Y.getState(doc.store, doc.clientID) - 'refused'.length;
  const anchor = [doc.clientID, clock, 'refused'.length];
  createThread(lease.comments.session.doc, {
    id: 'thread',
    commentId: 'first',
    authorId: other.id,
    body: 'About this',
    anchor,
    quote: 'refused',
  });
  return anchor;
}

/** Where text that a comment names is, to someone who has the document open. */
function placeOf(lease: ContentLease, anchor: Anchor): string {
  // Without a view, as Node has no DOM. Tiptap adds the plugins with the view.
  const editor = new Editor({
    element: null,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    extensions: editorExtensions(lease.session.doc),
  });
  try {
    const state = editor.state.reconfigure({ plugins: editor.extensionManager.plugins });
    return placeThread(state, { anchor, quoteLength: 'refused'.length }).status;
  } finally {
    editor.destroy();
  }
}

/** Resolves once the owner has the only thread, and sees that its text is gone. */
async function untilDetached(writer: ContentLease, refused: Anchor): Promise<void> {
  // What they would see if it still named the refused text.
  expect(placeOf(writer, refused)).toBe('waiting');
  await vi.waitFor(
    () => {
      const [thread] = readThreads(writer.comments.session.doc);
      if (thread === undefined) throw new Error('no thread yet');
      expect(placeOf(writer, thread.anchor)).toBe('detached');
    },
    { timeout: 5000 },
  );
}

test('a comment on refused text shows as detached to the owner', async () => {
  const { port } = await startServer();
  const { documentId, writer, db, manager, lease } = await sharedDocument(port);
  const heard = hearReplaced(lease);
  const anchor = writeWithComment(lease);
  await lower(db, documentId, 'commenter');

  manager.resume(other.id);
  await untilHeard(heard);
  const again = await reopen(manager, documentId, other);
  again.setOnServer();
  await untilDetached(writer, anchor);
});

test('back online with a lowered role, comments that connect only later are settled', async () => {
  const server = await startServer();
  const { documentId, writer, db, manager, lease } = await sharedDocument(server.port);
  const heard = hearReplaced(lease);
  manager.resume(other.id);
  await until(lease, isSettled);
  await until(lease.comments, isSettled);

  // Open, then offline: both docs stay "offline" until each is admitted again.
  const letContentIn = server.holdAdmission(`doc:${documentId}`);
  const letCommentsIn = server.holdAdmission(`doc:${documentId}:comments`);
  await dropSockets(server, lease);
  const anchor = writeWithComment(lease);
  await lower(db, documentId, 'commenter');
  letContentIn();
  await untilHeard(heard);
  expect(remarks(writer)).toEqual([]);

  const again = await reopen(manager, documentId, other);
  again.setOnServer();
  letCommentsIn();
  await untilDetached(writer, anchor);
  expect(await db.refusedEdits.count()).toBe(1);
});

test('the content waits for the comments to load, to settle those on refused text', async () => {
  const { port } = await startServer();
  const { documentId, writer, db, manager, lease } = await sharedDocument(port);
  const anchor = writeWithComment(lease);
  lease.release();
  await vi.waitFor(async () => {
    expect(await waitingKinds(db)).toEqual(['comments', 'content']);
  });
  await lower(db, documentId, 'commenter');

  let letGo = () => {};
  heldBack.set('comments', new Promise((resolve) => (letGo = resolve)));
  const slow = manager.acquire(documentId, other.id);
  heldBack.clear();
  const heard = hearReplaced(slow);
  slow.setOnServer();
  manager.resume(other.id);
  await until(slow, isSynced);
  await anotherResets(manager, db, other, owner);
  expect(heard).not.toHaveBeenCalled();

  letGo();
  await untilHeard(heard);
  const again = await reopen(manager, documentId, other);
  again.setOnServer();
  await untilDetached(writer, anchor);
});

test('closed during the fetch, a document is left to the next upload', async () => {
  const server = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(server.port);
  const anchor = writeWithComment(lease);
  await setGrantRole(documentId, other.id, 'commenter');
  manager.resume(other.id);
  await until(lease, isSynced);
  await until(lease.comments, isSettled);
  // Another open document keeps the connection up, and so the fetch going.
  await openLive(manager, await seedDocument(other.id), other);
  const letGo = server.holdBack(`doc:${documentId}`);
  const asked = timesAsked(server, documentId);
  await putGrant(db, documentId, other.id, 'commenter');
  await vi.waitFor(() => {
    expect(timesAsked(server, documentId)).toBe(asked + 1);
  });

  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(true);
  letGo();

  // Its reset waits for the closed document's to end. That one could no longer have saved what it
  // does to the comment.
  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content'],
  });
  expect(await db.refusedEdits.count()).toBe(1);
  const again = await reopen(manager, documentId, other);
  expect(paragraphs(again)).toEqual(['kept']);
  expect(readThreads(again.comments.session.doc)[0]?.anchor).not.toEqual(anchor);
});

test('released while its content is being swapped, a document closes only after that', async () => {
  const { port } = await startServer();
  const { documentId, db, manager, lease } = await sharedDocument(port);
  write(lease, 'refused');
  await lower(db, documentId, 'commenter');
  let closedEarly: boolean | undefined;
  const releasing = () => {
    lease.release();
    closedEarly = lease.session.doc.isDestroyed;
  };
  // In the swap's own transaction.
  db.refusedEdits.hook('creating', releasing);

  manager.resume(other.id);
  await vi.waitFor(
    () => {
      expect(lease.session.doc.isDestroyed).toBe(true);
    },
    { timeout: 10_000 },
  );

  expect(closedEarly).toBe(false);
  expect(manager.observe(documentId, other.id)).toBeNull();
  expect(await db.refusedEdits.count()).toBe(1);
  expect(paragraphs(await reopen(manager, documentId, other))).toEqual(['kept']);
});

/**
 * Uploads a document whose edits are refused, up to where the server has answered for both docs and
 * only what it has is left to record. `record` lets that go on.
 */
async function uploadUpToRecording(manager: ContentManager, documentId: string) {
  let record = () => {};
  recordsHeldBack.until = new Promise((resolve) => (record = resolve));
  const upload = manager.uploadInBackground(documentId, other.id);
  const watch = manager.observe(documentId, other.id);
  if (watch === null) throw new Error('not open');
  await vi.waitFor(
    () => {
      for (const state of [watch.getState(), watch.getCommentsState()]) {
        if (state?.kind !== 'connected' || !state.synced) throw new Error('not finished yet');
        if (!state.readOnly) expect(state.unsyncedChanges).toBe(0);
      }
    },
    { timeout: 5000 },
  );
  return { upload, watch, record };
}

test('a connection that drops before the reset interrupts the upload', async () => {
  const server = await startServer();
  const { documentId, db, manager } = await closedDocument(server.port, 'commenter');
  const { upload, watch, record } = await uploadUpToRecording(manager, documentId);
  for (const socket of server.openSockets) socket.destroy();
  await vi.waitFor(() => {
    expect(watch.getState()?.kind).toBe('offline');
  });
  record();

  expect(await upload).toEqual(INTERRUPTED);
  expect(await waitingKinds(db)).toContain('content');
  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content'],
  });
  expect(await waitingContent(db)).toEqual([]);
  expect(await db.refusedEdits.count()).toBe(1);
});

test('comments whose connection drops before the reset are left for the next round', async () => {
  const server = await startServer();
  const { documentId, db, manager } = await closedDocument(server.port, 'viewer');
  const { upload, watch, record } = await uploadUpToRecording(manager, documentId);
  const letIn = server.holdAdmission(`doc:${documentId}:comments`);
  server.closeConnections(`doc:${documentId}:comments`);
  await vi.waitFor(() => {
    expect(watch.getCommentsState()?.kind).not.toBe('connected');
  });
  expect(watch.getState()?.kind).toBe('connected');
  record();

  expect(await upload).toEqual({ kind: 'finished', refused: ['content'] });
  expect(await waitingKinds(db)).toEqual(['comments']);
  letIn();
  await vi.waitFor(() => {
    expect(manager.observe(documentId, other.id)).toBeNull();
  });
  expect(await manager.uploadInBackground(documentId, other.id)).toEqual({
    kind: 'finished',
    refused: ['content', 'comments'],
  });
  expect(await waitingContent(db)).toEqual([]);
  expect(await db.refusedEdits.count()).toBe(2);
});

// The base: content from before this device was out of step (overlapping edits design, §2).

/** The text of `documentId`'s base on this device, or null without one. */
async function baseText(db: LocalDatabase, documentId: string): Promise<string | null> {
  const base = await db.contentBases.get(documentId);
  if (base === undefined) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, base.state);
  return doc.getText('t').toJSON();
}

const untilBase = (db: LocalDatabase, documentId: string, expected: string | null) =>
  vi.waitFor(async () => {
    expect(await baseText(db, documentId)).toBe(expected);
  });

/** Adds `value` to the end of the document. */
const append = (lease: ContentLease, value: string) => {
  const content = lease.session.doc.getText('t');
  content.insert(content.length, value);
};

/** A document with 'hello' in it, open and in step on `db`. */
async function openHello(port: number, db: LocalDatabase) {
  const documentId = await seedDocument(owner.id);
  const manager = managerFor(port, tokenOf(owner), {}, db);
  const lease = await openLive(manager, documentId, owner);
  append(lease, 'hello');
  await until(lease, isSettled);
  return { documentId, manager, lease };
}

test('a document edited offline keeps its content from before', async () => {
  const server = await startServer();
  const db = newDatabase();
  const { documentId, lease } = await openHello(server.port, db);
  expect(await baseText(db, documentId)).toBeNull();

  await server.stop();
  await until(lease, (state) => state.kind === 'offline');
  append(lease, ' world');
  await untilBase(db, documentId, 'hello');
});

test('typing before the first connection keeps the content from before the first letter', async () => {
  const server = await startServer();
  const db = newDatabase();
  const { documentId, manager, lease } = await openHello(server.port, db);
  lease.release();
  await vi.waitFor(() => {
    expect(lease.session.doc.isDestroyed).toBe(true);
  });

  const letIn = server.holdAdmission(`doc:${documentId}`);
  const again = manager.acquire(documentId, owner.id);
  again.setOnServer();
  await again.session.loaded;
  expect(text(again)).toBe('hello');
  append(again, ' world');
  await untilBase(db, documentId, 'hello');

  letIn();
  await until(again, isSynced);
  await untilBase(db, documentId, null);
});

test('a base left from before is gone once in step', async () => {
  const { port } = await startServer();
  const db = newDatabase();
  const documentId = await seedDocument(owner.id);
  const stored = new Y.Doc();
  stored.getText('t').insert(0, 'old');
  await saveContent(db, documentId, stored);
  await saveBase(db, documentId, Y.encodeStateAsUpdate(stored), 0);
  expect(await baseText(db, documentId)).toBe('old');

  await openLive(managerFor(port, tokenOf(owner), {}, db), documentId, owner);
  await untilBase(db, documentId, null);
});

test('a background upload removes it', async () => {
  const server = await startServer();
  const db = newDatabase();
  const { documentId, manager, lease } = await openHello(server.port, db);
  await putOnDevice(db, documentId, owner);
  manager.pause();
  append(lease, ' world');
  await untilBase(db, documentId, 'hello');
  lease.release();
  expect(lease.session.doc.isDestroyed).toBe(true);

  manager.resume(owner.id);
  expect(await manager.uploadInBackground(documentId, owner.id)).toEqual(FINISHED);
  await untilBase(db, documentId, null);
  expect(await serverText(server.port, documentId)).toBe('hello world');
});

test('a second tab keeps the first one’s', async () => {
  const server = await startServer();
  const db = newDatabase();
  const { documentId, manager, lease } = await openHello(server.port, db);
  const otherDb = createLocalDatabase(db.name);
  const otherManager = managerFor(server.port, tokenOf(owner), {}, otherDb);
  const otherLease = await openLive(otherManager, documentId, owner);
  // Before the other tab deletes the database they share.
  cleanups.push(() => {
    manager.closeAll();
    db.close();
  });
  manager.pause();
  otherManager.pause();

  append(lease, ' one');
  await vi.waitFor(() => {
    expect(text(otherLease)).toBe('hello one');
  });
  await untilBase(db, documentId, 'hello');
  append(otherLease, ' two');
  await vi.waitFor(() => {
    expect(text(lease)).toBe('hello one two');
  });
  expect(await baseText(db, documentId)).toBe('hello');

  otherManager.resume(owner.id);
  await until(otherLease, isSynced);
  await untilBase(db, documentId, null);
});

test('a tab in step removes the base another tab saved before it connected', async () => {
  const server = await startServer();
  const db = newDatabase();
  const { documentId, manager, lease } = await openHello(server.port, db);
  const letIn = server.holdAdmission(`doc:${documentId}`);
  const takeIn = server.holdBack(`doc:${documentId}`);
  const otherDb = createLocalDatabase(db.name);
  const otherManager = managerFor(server.port, tokenOf(owner), {}, otherDb);
  cleanups.push(() => {
    manager.closeAll();
    db.close();
  });
  otherManager.resume(owner.id);
  const otherLease = otherManager.acquire(documentId, owner.id);
  otherLease.setOnServer();
  await otherLease.session.loaded;
  append(otherLease, ' world');
  await untilBase(db, documentId, 'hello');
  await vi.waitFor(() => {
    expect(text(lease)).toBe('hello world');
  });

  takeIn();
  await untilBase(db, documentId, null);
  expect(otherLease.getState().kind).not.toBe('connected');
  letIn();
});

const isReadOnly = (state: ConnectionState) =>
  state.kind === 'connected' && state.synced && state.readOnly;

test('a document in Trash keeps its base until its edits are uploaded', async () => {
  const server = await startServer();
  const db = newDatabase();
  const { documentId, manager, lease } = await openHello(server.port, db);
  manager.pause();
  append(lease, ' world');
  await untilBase(db, documentId, 'hello');
  await trashDocument(documentId);

  manager.resume(owner.id);
  await until(lease, isReadOnly);
  expect(await baseText(db, documentId)).toBe('hello');
  manager.pause();
  await restoreDocument(documentId);
  expect(await baseText(db, documentId)).toBe('hello');

  manager.resume(owner.id);
  await until(lease, (state) => isSynced(state) && !isReadOnly(state));
  await untilBase(db, documentId, null);
  expect(await serverText(server.port, documentId)).toBe('hello world');
});

test('an outdated app keeps the base until it is updated', async () => {
  const server = await startServer();
  const db = newDatabase();
  const { documentId, manager, lease } = await openHello(server.port, db);
  manager.pause();
  append(lease, ' world');
  await untilBase(db, documentId, 'hello');
  manager.closeAll();

  const old = managerFor(
    server.port,
    tokenOf(owner),
    {
      schemaVersion: 0,
      outdated: createOutdatedStore({
        storage: memoryStorage(),
        window: undefined,
        schemaVersion: 0,
      }),
    },
    db,
  );
  const oldLease = old.acquire(documentId, owner.id);
  oldLease.setOnServer();
  old.resume(owner.id);
  await until(oldLease, isReadOnly);
  expect(text(oldLease)).toBe('hello world');
  expect(await baseText(db, documentId)).toBe('hello');
  old.closeAll();

  await openLive(managerFor(server.port, tokenOf(owner), {}, db), documentId, owner);
  await untilBase(db, documentId, null);
  expect(await serverText(server.port, documentId)).toBe('hello world');
});

test('a document the server does not have yet keeps none', async () => {
  const { port } = await startServer();
  const db = newDatabase();
  const documentId = uuidv7();
  const lease = managerFor(port, tokenOf(owner), {}, db).acquire(documentId, owner.id);
  await lease.session.loaded;
  append(lease, 'new');
  await vi.waitFor(async () => {
    expect(await waitingKinds(db)).toEqual(['content']);
  });
  expect(await baseText(db, documentId)).toBeNull();
});

test('an edit through the manager records whose session it is', async () => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const a = await openLive(managerFor(port, tokenOf(owner)), documentId, owner);
  const b = await openLive(managerFor(port, tokenOf(other)), documentId, other);
  append(a, 'from a');
  append(b, 'from b');
  await vi.waitFor(() => {
    for (const { session } of [a, b]) {
      expect(readSessionUsers(session.doc)).toEqual(
        new Map([
          [a.session.doc.clientID, owner.id],
          [b.session.doc.clientID, other.id],
        ]),
      );
    }
  });
});
