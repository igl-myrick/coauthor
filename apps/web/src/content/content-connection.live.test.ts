// One document's connection against an in-process collab server and local Supabase.
import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import { createCollabServer, type CollabServer } from '@coauthor/server';
import {
  createSignedInUser,
  revokeGrant,
  seedDocument,
  seedGrant,
  serverDatabaseUrl,
  setGrantRole,
  supabaseUrl,
  trashDocument,
} from '@coauthor/server/testing';
import { uuidv7 } from '@coauthor/shared';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { afterEach, beforeAll, expect, test, vi, type MockInstance } from 'vitest';
import * as Y from 'yjs';
import type { ConnectionState } from './connection-state';
import {
  createContentConnection,
  DEFAULT_ASK_DELAYS,
  type ContentConnection,
} from './content-connection';
import { createPresenceHandle } from './presence-handle';

type User = { id: string; token: string };

let owner: User;
let other: User;
const cleanups: (() => unknown)[] = [];
/** The server the last `startServer` started. */
let current: CollabServer | undefined;

beforeAll(async () => {
  // Sign-ins are rate limited: two users for the whole file.
  owner = await createSignedInUser();
  other = await createSignedInUser();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startServer(databaseUrl = serverDatabaseUrl, port = 0): Promise<number> {
  const server: CollabServer = createCollabServer({
    databaseUrl,
    supabaseUrl,
    port,
    debounce: 0,
    maxDebounce: 0,
  });
  const listening = await server.listen();
  current = server;
  cleanups.push(() => server.destroy());
  return listening.port;
}

/**
 * Makes the server the last `startServer` started refuse everyone, as it does when it can't check
 * their access, until the result is called. Only this server: others share the database.
 */
function refuseAll(): () => void {
  let refusing = true;
  current!.hocuspocus.configuration.extensions.push({
    onAuthenticate: () =>
      refusing
        ? Promise.reject(Object.assign(new Error(), { reason: 'unavailable' }))
        : Promise.resolve(),
  });
  return () => {
    refusing = false;
  };
}

function socketTo(port: number, schemaVersion: number = CONTENT_SCHEMA_VERSION) {
  const socket = new HocuspocusProviderWebsocket({
    url: `ws://127.0.0.1:${port}?schemaVersion=${schemaVersion}`,
    delay: 50,
    minDelay: 50,
    maxDelay: 200,
  });
  cleanups.push(() => {
    socket.destroy();
  });
  return socket;
}

function connect(
  socket: HocuspocusProviderWebsocket,
  documentId: string,
  getToken: () => Promise<string | null>,
  options: {
    doc?: Y.Doc;
    onOutdated?: (version: number) => void;
    retryDelays?: readonly number[];
    onServerHas?: (onServer: Y.Snapshot) => void;
    stillWaiting?: () => Promise<boolean>;
    askDelays?: typeof DEFAULT_ASK_DELAYS;
  } = {},
): { connection: ContentConnection; doc: Y.Doc } {
  const doc = options.doc ?? new Y.Doc();
  const connection = createContentConnection({
    documentId,
    kind: 'content',
    doc,
    socket,
    getToken,
    onOutdated: options.onOutdated ?? (() => {}),
    presence: createPresenceHandle({ doc }),
    retryDelays: options.retryDelays ?? [50, 100],
    ...(options.onServerHas === undefined ? {} : { onServerHas: options.onServerHas }),
    ...(options.stillWaiting === undefined ? {} : { stillWaiting: options.stillWaiting }),
    ...(options.askDelays === undefined ? {} : { askDelays: options.askDelays }),
  });
  cleanups.push(() => {
    connection.close();
    doc.destroy();
  });
  return { connection, doc };
}

const tokenOf = (user: User) => () => Promise.resolve(user.token);

/** Resolves with the first state that matches, or fails after `timeout` ms. */
function until(
  connection: ContentConnection,
  matches: (state: ConnectionState) => boolean,
  timeout = 5000,
): Promise<ConnectionState> {
  return vi.waitFor(
    () => {
      const state = connection.getState();
      if (!matches(state)) throw new Error(`still ${JSON.stringify(state)}`);
      return state;
    },
    { timeout, interval: 10 },
  );
}

const isConnected = (state: ConnectionState) => state.kind === 'connected';
const isSynced = (state: ConnectionState) => state.kind === 'connected' && state.synced;

/** What a second device reads from the server for `documentId`. */
async function serverText(port: number, documentId: string, user: User = owner): Promise<string> {
  const { connection, doc } = connect(socketTo(port), documentId, tokenOf(user));
  connection.start();
  await until(connection, isSynced);
  return doc.getText('t').toJSON();
}

async function expectOnServer(port: number, documentId: string, text: string): Promise<void> {
  await vi.waitFor(
    async () => {
      expect(await serverText(port, documentId)).toContain(text);
    },
    { timeout: 5000, interval: 100 },
  );
}

test('an owner connects read-write and syncs', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const { connection } = connect(socketTo(port), documentId, tokenOf(owner));
  expect(connection.getState()).toEqual({ kind: 'waiting' });

  connection.start();
  const state = await until(connection, isSynced);
  expect(state).toMatchObject({ kind: 'connected', readOnly: false, synced: true });
});

test('edits made before connecting, on two devices, converge through the server', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const a = connect(socketTo(port), documentId, tokenOf(owner));
  const b = connect(socketTo(port), documentId, tokenOf(owner));
  a.doc.getText('t').insert(0, 'from a ');
  b.doc.getText('t').insert(0, 'from b ');

  a.connection.start();
  b.connection.start();
  await vi.waitFor(
    () => {
      const textA = a.doc.getText('t').toJSON();
      expect(textA).toContain('from a');
      expect(textA).toContain('from b');
      expect(b.doc.getText('t').toJSON()).toBe(textA);
    },
    { timeout: 5000 },
  );
});

test('a viewer connects read-only', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'viewer');
  const { connection } = connect(socketTo(port), documentId, tokenOf(other));
  connection.start();
  expect(await until(connection, isConnected)).toMatchObject({ readOnly: true });
});

test.each([
  { reason: 'forbidden', who: 'a stranger' },
  { reason: 'not_found', who: 'a document the server never had' },
  { reason: 'trashed', who: 'an editor of a trashed document' },
] as const)('$reason: $who is refused for good', async ({ reason }) => {
  const port = await startServer();
  let documentId = await seedDocument(owner.id);
  if (reason === 'not_found') documentId = uuidv7();
  if (reason === 'trashed') {
    await seedGrant(documentId, other.id, 'editor');
    await trashDocument(documentId);
  }
  const socket = socketTo(port);
  const getToken = vi.fn(tokenOf(other));
  const { connection } = connect(socket, documentId, getToken);
  connection.start();
  expect(await until(connection, (s) => s.kind === 'refused')).toEqual({ kind: 'refused', reason });
  const tokenCalls = getToken.mock.calls.length;

  // A reconnecting socket must not try again: a provider still attached would authenticate
  // again, asking for a token. (`connect` does nothing until the close has landed.)
  socket.disconnect();
  await vi.waitFor(() => {
    expect(socket.status).toBe('disconnected');
  });
  void socket.connect();
  await vi.waitFor(() => {
    expect(socket.status).toBe('connected');
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(getToken).toHaveBeenCalledTimes(tokenCalls);
  expect(connection.getState()).toEqual({ kind: 'refused', reason });
  connection.start();
  expect(connection.getState()).toEqual({ kind: 'refused', reason });
});

test('a refused token pauses, and a valid token connects on the retry', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  let token = 'garbage';
  const { connection } = connect(socketTo(port), documentId, () => Promise.resolve(token));
  connection.start();
  await until(connection, (s) => s.kind === 'paused');

  token = owner.token;
  await until(connection, isSynced);
});

test('no token pauses rather than connecting', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const { connection } = connect(socketTo(port), documentId, () => Promise.resolve(null));
  connection.start();
  await until(connection, (s) => s.kind === 'paused');
});

test('an unavailable server is retried until it answers', async () => {
  const brokenUrl = new URL(serverDatabaseUrl);
  brokenUrl.password = 'wrong';
  const port = await startServer(brokenUrl.toString());
  const documentId = await seedDocument(owner.id);
  const socket0 = socketTo(port);
  const { connection, doc } = connect(socket0, documentId, tokenOf(owner));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  connection.start();
  await until(connection, (s) => s.kind === 'unavailable');

  // The broken server goes, as in a restart: its process, and so the socket, ends. (Destroying
  // an in-process server leaves a socket that never authenticated open, so drop it here.)
  await cleanups.shift()?.();
  socket0.disconnect();
  // The close is asynchronous, and `connect` does nothing while the socket still looks open.
  await vi.waitFor(() => {
    expect(socket0.status).toBe('disconnected');
  });
  await startServer(serverDatabaseUrl, port);
  void socket0.connect();
  await until(connection, isSynced);
  doc.getText('t').insert(0, 'after the outage');
  await expectOnServer(port, documentId, 'after the outage');
});

test('an outdated app is told so and connects read-only', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const onOutdated = vi.fn();
  const { connection } = connect(socketTo(port, 0), documentId, tokenOf(owner), { onOutdated });
  connection.start();
  expect(await until(connection, isConnected)).toMatchObject({ readOnly: true });
  await vi.waitFor(() => {
    expect(onOutdated).toHaveBeenCalledWith(CONTENT_SCHEMA_VERSION);
  });
});

test('pause stops the connection and start resumes it', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const { connection, doc } = connect(socketTo(port), documentId, tokenOf(owner));
  connection.start();
  await until(connection, isSynced);

  connection.pause();
  expect(connection.getState()).toEqual({ kind: 'paused' });
  doc.getText('t').insert(0, 'while paused');
  connection.start();
  await until(connection, isSynced);
  await expectOnServer(port, documentId, 'while paused');
});

// Review focus 1: a provider recreated for the same document on the same socket must sync.
test.each([
  'refused, then granted',
  'paused by a refused token, then started',
  'unavailable, then retried',
  'closed, then opened again at once',
] as const)('recreated on one socket after being %s, it syncs', async (path) => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const socket = socketTo(port);
  const text = `after: ${path}`;

  if (path === 'refused, then granted') {
    const first = connect(socket, documentId, tokenOf(other));
    first.connection.start();
    await until(first.connection, (s) => s.kind === 'refused');
    first.connection.close();
    await seedGrant(documentId, other.id, 'editor');
    const second = connect(socket, documentId, tokenOf(other));
    second.connection.start();
    await until(second.connection, isSynced);
    second.doc.getText('t').insert(0, text);
  } else if (path === 'paused by a refused token, then started') {
    let token = 'garbage';
    // A long retry delay, so `start` is what reconnects.
    const { connection, doc } = connect(socket, documentId, () => Promise.resolve(token), {
      retryDelays: [60_000],
    });
    connection.start();
    await until(connection, (s) => s.kind === 'paused');
    token = owner.token;
    connection.start();
    await until(connection, isSynced);
    doc.getText('t').insert(0, text);
  } else if (path === 'unavailable, then retried') {
    const admitAgain = refuseAll();
    const { connection, doc } = connect(socket, documentId, tokenOf(owner));
    connection.start();
    await until(connection, (s) => s.kind === 'unavailable');
    admitAgain();
    await until(connection, isSynced);
    doc.getText('t').insert(0, text);
  } else {
    const first = connect(socket, documentId, tokenOf(owner));
    first.connection.start();
    await until(first.connection, isSynced);
    first.connection.close();
    const second = connect(socket, documentId, tokenOf(owner));
    second.connection.start();
    await until(second.connection, isSynced);
    second.doc.getText('t').insert(0, text);
  }

  await expectOnServer(port, documentId, text);
});

/** Every state the connection passes through, from now on. */
function recordStates(connection: ContentConnection): ConnectionState[] {
  const states: ConnectionState[] = [];
  const unsubscribe = connection.subscribe(() => states.push(connection.getState()));
  cleanups.push(unsubscribe);
  return states;
}

test('demote, raise, then revoke while open', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const { connection, doc } = connect(socketTo(port), documentId, tokenOf(other));
  connection.start();
  expect(await until(connection, isSynced)).toMatchObject({ readOnly: false });

  const states = recordStates(connection);
  await setGrantRole(documentId, other.id, 'viewer');
  await until(connection, (s) => s.kind === 'connected' && s.readOnly);
  // In place: the same connection, never reconnecting.
  expect(states.map((s) => s.kind)).not.toContain('connecting');

  await setGrantRole(documentId, other.id, 'editor');
  await until(connection, (s) => s.kind === 'connected' && !s.readOnly && s.synced);
  expect(states.map((s) => s.kind)).toContain('connecting');
  doc.getText('t').insert(0, 'after the raise');
  await expectOnServer(port, documentId, 'after the raise');

  await revokeGrant(documentId, other.id);
  expect(await until(connection, (s) => s.kind === 'refused')).toEqual({
    kind: 'refused',
    reason: 'forbidden',
  });
});

test('a demotion holds while disconnected, until the server answers again', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const socket = socketTo(port);
  const { connection } = connect(socket, documentId, tokenOf(other));
  connection.start();
  await until(connection, isSynced);
  await setGrantRole(documentId, other.id, 'viewer');
  await until(connection, (s) => s.kind === 'connected' && s.readOnly);

  socket.disconnect();
  expect(await until(connection, (s) => s.kind === 'offline')).toEqual({
    kind: 'offline',
    wasReadOnly: true,
  });
  connection.pause();
  expect(connection.getState()).toEqual({ kind: 'paused', wasReadOnly: true });

  await setGrantRole(documentId, other.id, 'editor');
  void socket.connect();
  connection.start();
  expect(await until(connection, isSynced)).toMatchObject({ readOnly: false });
  socket.disconnect();
  expect(await until(connection, (s) => s.kind === 'offline')).toEqual({ kind: 'offline' });
});

test('a raise ends the read-only answer before the new connection is up', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'viewer');
  const { connection } = connect(socketTo(port), documentId, tokenOf(other));
  connection.start();
  await until(connection, isSynced);
  const states = recordStates(connection);

  await setGrantRole(documentId, other.id, 'editor');
  await until(connection, (s) => s.kind === 'connected' && !s.readOnly);
  expect(states).toContainEqual({ kind: 'connecting' });
});

test('trash while open is refused as trashed', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const { connection } = connect(socketTo(port), documentId, tokenOf(other));
  connection.start();
  await until(connection, isSynced);
  await trashDocument(documentId);
  expect(await until(connection, (s) => s.kind === 'refused')).toEqual({
    kind: 'refused',
    reason: 'trashed',
  });
});

test('after a server restart it resumes with the socket, without a retry delay', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  // Only the socket's own reconnect can bring it back within the test.
  const { connection, doc } = connect(socketTo(port), documentId, tokenOf(owner), {
    retryDelays: [60_000],
  });
  connection.start();
  await until(connection, isSynced);
  const states = recordStates(connection);

  // The first cleanup stops the server.
  await cleanups.shift()?.();
  await until(connection, (s) => s.kind === 'offline');
  doc.getText('t').insert(0, 'while it was down');
  await startServer(serverDatabaseUrl, port);

  await until(connection, isSynced);
  expect(states.map((s) => s.kind)).not.toContain('unavailable');
  await expectOnServer(port, documentId, 'while it was down');
});

// Hocuspocus says "Reset Connection" when handling a message throws: reconnecting at once could loop.
test.each(['Server closed the connection', 'Reset Connection'])(
  'an unknown server close retries as unavailable: %s',
  async (reason) => {
    const port = await startServer();
    const documentId = await seedDocument(owner.id);
    const { connection } = connect(socketTo(port), documentId, tokenOf(owner), {
      retryDelays: [50],
    });
    connection.start();
    await until(connection, isSynced);
    const states = recordStates(connection);

    const served = current!.hocuspocus.documents.get(`doc:${documentId}`)!.getConnections();
    expect(served).toHaveLength(1);
    served[0]!.close({ code: 1000, reason });
    await vi.waitFor(() => expect(states.map((s) => s.kind)).toContain('unavailable'));
    await until(connection, isSynced);
  },
);

/** Makes the server take `delay` ms over each sync message it is sent, so what is on its way shows. */
function slowServer(delay: number): void {
  current!.hocuspocus.configuration.extensions.push({
    async beforeSync() {
      // The server's own slowness, not a wait for a result.
      await new Promise((resolve) => setTimeout(resolve, delay));
    },
  });
}

/** The document's text on the server now, without connecting to it. */
function textOnServer(documentId: string): string | undefined {
  return current!.hocuspocus.documents.get(`doc:${documentId}`)?.getText('t').toJSON();
}

const isSettled = (state: ConnectionState) =>
  state.kind === 'connected' && state.synced && state.unsyncedChanges === 0;

/** Every time, from now on, that the connection reads as saved while the server lacks some of `doc`. */
function recordEarlyReadings(connection: ContentConnection, doc: Y.Doc, documentId: string) {
  const early: { server: string | undefined; local: string }[] = [];
  const unsubscribe = connection.subscribe(() => {
    if (!isSettled(connection.getState())) return;
    const server = textOnServer(documentId);
    const local = doc.getText('t').toJSON();
    if (server !== local) early.push({ server, local });
  });
  cleanups.push(unsubscribe);
  return early;
}

/** The sync protocol's message type for one edit. */
const SYNC_UPDATE = 2;

/** Drops the socket, and waits for the connection to notice. */
async function goOffline(
  socket: HocuspocusProviderWebsocket,
  connection: ContentConnection,
): Promise<void> {
  socket.disconnect();
  await until(connection, (s) => s.kind === 'offline');
}

test('after offline edits, it never reads synced with nothing unsynced before the server has them all', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const socket = socketTo(port);
  const { connection, doc } = connect(socket, documentId, tokenOf(owner));
  connection.start();
  await until(connection, isSettled);

  await goOffline(socket, connection);
  for (let i = 0; i < 20; i += 1) doc.getText('t').insert(i, String.fromCharCode(97 + i));
  slowServer(20);
  const early = recordEarlyReadings(connection, doc, documentId);
  void socket.connect();
  await vi.waitFor(
    () => {
      expect(textOnServer(documentId)).toBe('abcdefghijklmnopqrst');
    },
    { timeout: 5000 },
  );
  await until(connection, isSettled);
  expect(early).toEqual([]);
});

test('an edit whose predecessor the server never got leaves nobody else syncing for good', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const held = () => current!.hocuspocus.documents.get(`doc:${documentId}`)?.store.pendingStructs;
  // Ben keeps the document open on the server throughout.
  const ben = connect(socketTo(port), documentId, tokenOf(other));
  ben.connection.start();
  await until(ben.connection, isSettled);

  // Ana reopens the document with an edit made offline, and types before the server has asked
  // for that one. Everything she sends after that is lost.
  const socket = socketTo(port);
  const ana = connect(socket, documentId, tokenOf(owner));
  ana.doc.getText('t').insert(0, 'offline');
  let lost: MockInstance | undefined;
  const unsubscribe = ana.connection.subscribe(() => {
    if (!isConnected(ana.connection.getState())) return;
    unsubscribe();
    ana.doc.getText('t').insert(7, ' typed');
    lost = vi.spyOn(socket, 'send').mockImplementation(() => {});
  });
  ana.connection.start();
  await vi.waitFor(() => {
    expect(held()).toBeTruthy();
  });
  expect(textOnServer(documentId)).toBe('');
  await goOffline(socket, ana.connection);

  ben.doc.getText('t').insert(0, 'from ben');
  await until(ben.connection, isSettled);
  const opened = connect(socketTo(port), documentId, tokenOf(other));
  opened.connection.start();
  await until(opened.connection, isSettled);
  expect(opened.doc.getText('t').toJSON()).toBe('from ben');
  // It was passed what the server can't use yet, and still settled.
  expect(opened.doc.store.pendingStructs).not.toBeNull();

  lost!.mockRestore();
  void socket.connect();
  await until(ana.connection, isSettled);
  const everyone = [ana, ben, opened];
  await vi.waitFor(() => {
    const texts = everyone.map(({ doc }) => doc.getText('t').toJSON());
    expect(texts[0]).toContain('offline typed');
    expect(texts[0]).toContain('from ben');
    expect(new Set([...texts, textOnServer(documentId)]).size).toBe(1);
  });
  for (const { connection } of everyone) await until(connection, isSettled);
  expect(held()).toBeNull();
});

test('edits keep coming after a reconnect: it still settles', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const socket = socketTo(port);
  const { connection, doc } = connect(socket, documentId, tokenOf(owner));
  connection.start();
  await until(connection, isSettled);
  await goOffline(socket, connection);
  doc.getText('t').insert(0, 'offline.');
  slowServer(5);
  const early = recordEarlyReadings(connection, doc, documentId);

  void socket.connect();
  await until(connection, isConnected);
  for (let i = 0; i < 50; i += 1) {
    doc.getText('t').insert(doc.getText('t').length, 'x');
    // The pace of the typing itself, for a second.
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await until(connection, isSettled);
  expect(textOnServer(documentId)).toBe(`offline.${'x'.repeat(50)}`);
  expect(early).toEqual([]);
});

test("the server's answer is passed on after a pause in typing", async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const onServerHas = vi.fn<(onServer: Y.Snapshot) => void>();
  const { connection, doc } = connect(socketTo(port), documentId, tokenOf(owner), {
    onServerHas,
    askDelays: { ...DEFAULT_ASK_DELAYS, afterChange: 50 },
  });
  connection.start();
  await until(connection, isSettled);
  onServerHas.mockClear();

  const states = recordStates(connection);
  doc.getText('t').insert(0, 'typed');
  await vi.waitFor(() => {
    const onServer = onServerHas.mock.lastCall?.[0];
    expect(onServer).toBeDefined();
    expect(Y.snapshotContainsUpdate(onServer!, Y.encodeStateAsUpdate(doc))).toBe(true);
  });
  // Asking again never takes `synced` back.
  expect(states.every(isSynced)).toBe(true);
  await until(connection, isSettled);
});

/** Two connected owners' devices: what one types, the other receives. */
async function receiving(stillWaiting: () => Promise<boolean>) {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const onServerHas = vi.fn<(onServer: Y.Snapshot) => void>();
  const writer = connect(socketTo(port), documentId, tokenOf(owner));
  const reader = connect(socketTo(port), documentId, tokenOf(owner), {
    onServerHas,
    stillWaiting,
    askDelays: { ...DEFAULT_ASK_DELAYS, afterChange: 50, afterReceived: 50 },
  });
  writer.connection.start();
  reader.connection.start();
  await until(writer.connection, isSettled);
  await until(reader.connection, isSettled);
  onServerHas.mockClear();
  let typed = '';
  /** Types on one device, and waits until the other has it. */
  const type = async () => {
    typed = `x${typed}`;
    writer.doc.getText('t').insert(0, 'x');
    await vi.waitFor(() => {
      expect(reader.doc.getText('t').toJSON()).toBe(typed);
    });
  };
  return { reader, onServerHas, type };
}

test('received changes with nothing left waiting ask the server nothing', async () => {
  const stillWaiting = vi.fn(() => Promise.resolve(false));
  const { onServerHas, type } = await receiving(stillWaiting);

  for (const checks of [1, 2, 3]) {
    await type();
    await vi.waitFor(() => {
      expect(stillWaiting).toHaveBeenCalledTimes(checks);
    });
  }

  expect(onServerHas).not.toHaveBeenCalled();
});

test('a received change asks the server while something is still waiting', async () => {
  const { onServerHas, type } = await receiving(() => Promise.resolve(true));
  await type();
  await vi.waitFor(() => {
    expect(onServerHas).toHaveBeenCalled();
  });
});

test('failing to check what is still waiting is logged, and the document still syncs', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanups.push(() => {
    warn.mockRestore();
  });
  const failure = new Error('no database');
  const { reader, type } = await receiving(() => Promise.reject(failure));
  await type();
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalledWith(expect.any(String), failure);
  });
  await type();
  expect(isSettled(reader.connection.getState())).toBe(true);
});

test('asking after a change never hides edits still on their way', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const onServerHas = vi.fn<(onServer: Y.Snapshot) => void>();
  const { connection, doc } = connect(socketTo(port), documentId, tokenOf(owner), {
    onServerHas,
    askDelays: { ...DEFAULT_ASK_DELAYS, afterChange: 50 },
  });
  connection.start();
  await until(connection, isSettled);
  onServerHas.mockClear();

  // The server is still taking these in long after the pause that asks it.
  slowServer(20);
  const early = recordEarlyReadings(connection, doc, documentId);
  for (let i = 0; i < 20; i += 1) doc.getText('t').insert(i, 'x');
  await vi.waitFor(
    () => {
      expect(textOnServer(documentId)).toBe('x'.repeat(20));
      expect(onServerHas).toHaveBeenCalled();
    },
    { timeout: 5000 },
  );
  await until(connection, isSettled);
  expect(early).toEqual([]);
});

test('an edit made just as it reads synced is not hidden by earlier acknowledgements', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const socket = socketTo(port);
  const { connection, doc } = connect(socket, documentId, tokenOf(owner));
  connection.start();
  await until(connection, isSettled);
  await goOffline(socket, connection);
  for (let i = 0; i < 5; i += 1) doc.getText('t').insert(i, 'x');
  slowServer(20);
  const early = recordEarlyReadings(connection, doc, documentId);
  const unsubscribe = connection.subscribe(() => {
    if (!isSynced(connection.getState())) return;
    unsubscribe();
    doc.getText('t').insert(5, '!');
  });

  void socket.connect();
  await vi.waitFor(
    () => {
      expect(textOnServer(documentId)).toBe('xxxxx!');
    },
    { timeout: 5000 },
  );
  await until(connection, isSettled);
  expect(early).toEqual([]);
});

test('a read-only connection is synced once the server answers', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'viewer');
  const onServerHas = vi.fn<(onServer: Y.Snapshot) => void>();
  const { connection, doc } = connect(socketTo(port), documentId, tokenOf(other), {
    onServerHas,
    askDelays: { ...DEFAULT_ASK_DELAYS, again: [0], afterChange: 50 },
  });
  doc.getText('t').insert(0, 'refused');
  connection.start();
  expect(await until(connection, isSynced)).toMatchObject({ readOnly: true });
  expect(onServerHas).toHaveBeenCalledTimes(1);

  // Only a change asks again: the server will never have the refused edit.
  doc.getText('t').insert(0, 'also ');
  await vi.waitFor(() => {
    expect(onServerHas.mock.calls.length).toBeGreaterThan(1);
  });
  expect(onServerHas).toHaveBeenCalledTimes(2);
  const onServer = onServerHas.mock.lastCall![0];
  expect(Y.snapshotContainsUpdate(onServer, Y.encodeStateAsUpdate(doc))).toBe(false);
  expect(textOnServer(documentId)).toBe('');
});

test('turned read-only while catching up, it never reads as saved with edits refused', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'editor');
  const socket = socketTo(port);
  const { connection, doc } = connect(socket, documentId, tokenOf(other));
  connection.start();
  await until(connection, isSettled);
  await goOffline(socket, connection);
  for (let i = 0; i < 20; i += 1) doc.getText('t').insert(i, String.fromCharCode(97 + i));

  // Asking again resets the count, and only then does the server take in five edits, which uses
  // it up. It applies the new role before it reads the sixth.
  const ask = vi.spyOn(HocuspocusProvider.prototype, 'forceSync');
  cleanups.push(() => {
    ask.mockRestore();
  });
  let updates = 0;
  current!.hocuspocus.configuration.extensions.push({
    async beforeSync({ type }: { type: number }) {
      if (type !== SYNC_UPDATE) return;
      updates += 1;
      if (updates === 1) {
        await vi.waitFor(() => {
          expect(ask).toHaveBeenCalled();
        });
      }
      if (updates !== 6) return;
      await setGrantRole(documentId, other.id, 'viewer');
      await vi.waitFor(() => {
        const served = current!.hocuspocus.documents.get(`doc:${documentId}`)?.getConnections();
        expect(served?.map(({ readOnly }) => readOnly)).toEqual([true]);
      });
    },
  });
  const early = recordEarlyReadings(connection, doc, documentId);
  void socket.connect();
  const state = await until(connection, isSynced);
  expect(textOnServer(documentId)).toBe('abcde');
  expect(state).toMatchObject({ readOnly: true });
  expect(early).toEqual([]);
});

test('it still syncs when what the server has can’t be handed on, and logs it', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanups.push(() => {
    warn.mockRestore();
  });
  const failure = new Error('not handed on');
  const { connection } = connect(socketTo(port), documentId, tokenOf(owner), {
    onServerHas: () => {
      throw failure;
    },
  });
  connection.start();
  await until(connection, isSettled);
  expect(warn).toHaveBeenCalledWith(expect.any(String), failure);
});

// What a listener does with a state is over before the connection goes on.
test.each([
  ['connecting', 'close'],
  ['connecting', 'pause'],
  ['connecting', 'restart'],
  ['unavailable', 'close'],
  ['unavailable', 'pause'],
  ['unavailable', 'restart'],
] as const)('told it is %s, a listener may %s the connection', async (kind, action) => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const socket = socketTo(port);
  const { connection } = connect(socket, documentId, tokenOf(owner), { retryDelays: [50] });
  connection.start();
  await until(connection, isSynced);
  const attached = () =>
    [...socket.configuration.providerMap.values()].filter(
      ({ configuration }) => configuration.name === `doc:${documentId}`,
    ).length;
  expect(attached()).toBe(1);

  let acted = false;
  connection.subscribe(() => {
    if (acted || connection.getState().kind !== kind) return;
    acted = true;
    if (action === 'close') connection.close();
    else connection.pause();
    if (action === 'restart') connection.start();
  });
  const served = current!.hocuspocus.documents.get(`doc:${documentId}`)!.getConnections();
  served[0]!.close({ code: 1000, reason: kind === 'connecting' ? 'reconnect' : 'unavailable' });
  await vi.waitFor(() => {
    expect(acted).toBe(true);
  });
  if (action === 'restart') await until(connection, isSynced);
  // Longer than the retry delay, which must not have been left running: nothing shows that.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(attached()).toBe(action === 'restart' ? 1 : 0);
  if (action === 'pause') expect(connection.getState()).toEqual({ kind: 'paused' });
});

test('a socket drop is offline, not refused', async () => {
  const port = await startServer();
  const documentId = await seedDocument(owner.id);
  const socket = socketTo(port);
  const { connection } = connect(socket, documentId, tokenOf(owner));
  connection.start();
  await until(connection, isSynced);
  const states = recordStates(connection);

  socket.disconnect();
  await until(connection, (s) => s.kind === 'offline');
  void socket.connect();
  await until(connection, isSynced);
  const kinds = states.map((s) => s.kind);
  expect(kinds).not.toContain('refused');
  expect(kinds).not.toContain('unavailable');
});
