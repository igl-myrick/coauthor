// Fetching the server's version of a doc, against an in-process collab server and local Supabase.
import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import { createCollabServer, type CollabServer } from '@coauthor/server';
import {
  createSignedInUser,
  seedDocument,
  seedGrant,
  serverDatabaseUrl,
  supabaseUrl,
} from '@coauthor/server/testing';
import { documentName, type DocumentKind } from '@coauthor/shared';
import {
  HocuspocusProviderWebsocket,
  MessageType,
  WebSocketStatus,
  type HocuspocusProvider,
} from '@hocuspocus/provider';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { createContentConnection } from './content-connection';
import { fetchServerVersion } from './fetch-server-version';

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
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startServer(): Promise<{ server: CollabServer; port: number }> {
  const server = createCollabServer({
    databaseUrl: serverDatabaseUrl,
    supabaseUrl,
    port: 0,
    debounce: 0,
    maxDebounce: 0,
  });
  const { port } = await server.listen();
  cleanups.push(() => server.destroy());
  return { server, port };
}

/** A socket that is up, and the providers attached to it. */
async function socketTo(
  port: number,
  schemaVersion: number = CONTENT_SCHEMA_VERSION,
  providers = new Map<string, HocuspocusProvider>(),
) {
  const socket = new HocuspocusProviderWebsocket({
    url: `ws://127.0.0.1:${port}?schemaVersion=${schemaVersion}`,
    providerMap: providers,
  });
  cleanups.push(() => {
    socket.destroy();
  });
  await vi.waitFor(() => {
    expect(socket.status).toBe(WebSocketStatus.Connected);
  });
  return { socket, providers };
}

const tokenOf = (user: User) => () => Promise.resolve(user.token);

function docSaying(text: string): Y.Doc {
  const doc = new Y.Doc();
  doc.getText('t').insert(0, text);
  return doc;
}

/** A document whose `kind` has `doc` on the server, and which `other` has `role` on. */
async function documentSaying(
  port: number,
  kind: DocumentKind,
  role: 'viewer' | 'commenter' | 'editor' | null,
  doc = docSaying('hello'),
): Promise<string> {
  const documentId = await seedDocument(owner.id);
  if (role !== null) await seedGrant(documentId, other.id, role);
  const { socket } = await socketTo(port);
  const connection = createContentConnection({
    documentId,
    kind,
    doc,
    socket,
    getToken: tokenOf(owner),
    onOutdated: () => {},
  });
  cleanups.push(() => {
    connection.close();
    doc.destroy();
  });
  connection.start();
  await vi.waitFor(
    () => {
      expect(connection.serverHasAll()).toBe(true);
    },
    { timeout: 5000 },
  );
  return documentId;
}

function fetchAs(
  user: User,
  documentId: string,
  socket: HocuspocusProviderWebsocket,
  options: Partial<Parameters<typeof fetchServerVersion>[0]> = {},
) {
  return fetchServerVersion({
    documentId,
    kind: 'content',
    socket,
    getToken: tokenOf(user),
    onOutdated: () => {},
    ...options,
  });
}

/** What a socket sent from now on: each message's type, and what follows it. */
function watchSent(socket: HocuspocusProviderWebsocket) {
  const sent: { type: MessageType; body: number[] }[] = [];
  const send = socket.send.bind(socket);
  vi.spyOn(socket, 'send').mockImplementation((message: Uint8Array) => {
    // The address comes first, with its length in one byte.
    const [length = 0] = message;
    sent.push({ type: message[1 + length] as MessageType, body: [...message.slice(2 + length)] });
    send(message);
  });
  return sent;
}

/** Makes the server answer no sync message; resolves once it holds one back. */
function neverAnswers(server: CollabServer): Promise<void> {
  let letGo = () => {};
  const released = new Promise<void>((resolve) => (letGo = resolve));
  cleanups.push(() => {
    letGo();
  });
  return new Promise((reached) => {
    server.hocuspocus.configuration.extensions.push({
      async beforeSync() {
        reached();
        await released;
      },
    });
  });
}

test.each(['content', 'comments'] as const)(
  "a viewer gets the server's %s, unseen and sending nothing",
  async (kind) => {
    const { server, port } = await startServer();
    const documentId = await documentSaying(port, kind, 'viewer');
    const { socket, providers } = await socketTo(port);
    const sent = watchSent(socket);

    const doc = await fetchAs(other, documentId, socket, { kind });

    expect(doc?.getText('t').toJSON()).toBe('hello');
    doc?.destroy();
    expect(providers.size).toBe(0);
    expect(socket.status).toBe(WebSocketStatus.Connected);
    // The document stays open on the server for the owner, whose connection is then the only one.
    await vi.waitFor(() => {
      const open = server.hocuspocus.documents.get(documentName(documentId, kind));
      expect(open?.getConnectionsCount()).toBe(1);
    });
    const types = sent.map(({ type }) => type);
    expect(types).toContain(MessageType.Sync);
    expect(types).not.toContain(MessageType.Awareness);
    // It may ask (0), or answer that it has nothing (1, then an empty update of two bytes).
    const syncs = sent.filter(({ type }) => type === MessageType.Sync).map(({ body }) => body);
    for (const answer of syncs.filter(([step]) => step !== 0)) expect(answer).toEqual([1, 2, 0, 0]);
  },
);

test('null when what the server sent could not be applied', async () => {
  const { port } = await startServer();
  const documentId = await documentSaying(port, 'content', 'viewer');
  // The provider logs the error and goes on as if it had the content.
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanups.push(() => {
    logged.mockRestore();
  });
  class FailingToApply extends Map<string, HocuspocusProvider> {
    override set(key: string, provider: HocuspocusProvider) {
      provider.document.on('beforeTransaction', () => {
        throw new Error('cannot apply');
      });
      return super.set(key, provider);
    }
  }
  const { socket, providers } = await socketTo(port, CONTENT_SCHEMA_VERSION, new FailingToApply());

  expect(await fetchAs(other, documentId, socket)).toBeNull();

  expect(logged).toHaveBeenCalled();
  expect(providers.size).toBe(0);
});

test('edits the server only holds as pending do not stand in the way', async () => {
  const { port } = await startServer();
  // Someone's third word and a deletion in it, without the second word they build on.
  const writer = docSaying('hello');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(writer));
  writer.getText('t').insert(5, ' second');
  const second = Y.encodeStateVector(writer);
  writer.getText('t').insert(12, ' third');
  writer.getText('t').delete(13, 2);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(writer, second));
  expect(doc.store.pendingStructs).not.toBeNull();
  const documentId = await documentSaying(port, 'content', 'viewer', doc);
  const { socket } = await socketTo(port);

  const fetched = await fetchAs(other, documentId, socket);

  expect(fetched?.getText('t').toJSON()).toBe('hello');
  expect(fetched?.store.pendingStructs).not.toBeNull();
  expect(fetched?.store.pendingDs).not.toBeNull();
  fetched?.destroy();
});

test('it shares the socket with the open document', async () => {
  const { port } = await startServer();
  const documentId = await documentSaying(port, 'content', 'viewer');
  const { socket, providers } = await socketTo(port);
  const doc = new Y.Doc();
  const connection = createContentConnection({
    documentId,
    kind: 'content',
    doc,
    socket,
    getToken: tokenOf(other),
    onOutdated: () => {},
  });
  cleanups.push(() => {
    connection.close();
    doc.destroy();
  });
  // An edit from before the role was lowered.
  doc.getText('t').insert(0, 'refused');
  connection.start();
  await vi.waitFor(() => {
    expect(connection.getState()).toMatchObject({ kind: 'connected', readOnly: true });
  });

  const fetched = await fetchAs(other, documentId, socket);

  expect(fetched?.getText('t').toJSON()).toBe('hello');
  fetched?.destroy();
  expect(connection.getState()).toMatchObject({ kind: 'connected', readOnly: true });
  expect(providers.size).toBe(1);
});

test.each([
  ['the role can write the content', 'content', 'editor'],
  ['the role can write the comments', 'comments', 'commenter'],
  ['access is refused', 'content', null],
] as const)('null when %s', async (_, kind, role) => {
  const { port } = await startServer();
  const documentId = await documentSaying(port, kind, role);
  const { socket, providers } = await socketTo(port);

  expect(await fetchAs(other, documentId, socket, { kind })).toBeNull();
  expect(providers.size).toBe(0);
});

test('null without a session, asking the server nothing', async () => {
  const { port } = await startServer();
  const { socket, providers } = await socketTo(port);
  const sent = watchSent(socket);
  const documentId = await seedDocument(owner.id);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  const doc = await fetchAs(other, documentId, socket, {
    getToken: () => Promise.resolve(null),
  });

  expect(doc).toBeNull();
  expect(providers.size).toBe(0);
  expect(sent.map(({ type }) => type)).toEqual([MessageType.CLOSE]);
  // Not even the one that would have ended the wait.
  expect(vi.getTimerCount()).toBe(0);
});

test('null when the socket drops before the server has answered', async () => {
  const { server, port } = await startServer();
  const documentId = await documentSaying(port, 'content', 'viewer');
  const { socket, providers } = await socketTo(port);
  const heldBack = neverAnswers(server);

  const fetching = fetchAs(other, documentId, socket);
  await heldBack;
  socket.disconnect();

  expect(await fetching).toBeNull();
  expect(providers.size).toBe(0);
});

test('null while the socket is down', async () => {
  const { port } = await startServer();
  const { socket, providers } = await socketTo(port);
  socket.disconnect();
  await vi.waitFor(() => {
    expect(socket.status).toBe(WebSocketStatus.Disconnected);
  });

  expect(await fetchAs(other, await seedDocument(owner.id), socket)).toBeNull();
  expect(providers.size).toBe(0);
});

test.each([
  ['60 seconds', 60_000, {}],
  ['`timeoutMs`', 1000, { timeoutMs: 1000 }],
] as const)('null after %s', async (_, timeoutMs, options) => {
  const { port } = await startServer();
  const documentId = await seedDocument(owner.id);
  const { socket, providers } = await socketTo(port);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const settled = vi.fn();

  // A token that never comes, so the server is never asked.
  const fetching = fetchAs(other, documentId, socket, {
    getToken: () => new Promise(() => {}),
    ...options,
  });
  void fetching.then(settled);
  await vi.advanceTimersByTimeAsync(timeoutMs - 1);
  expect(settled).not.toHaveBeenCalled();
  expect(providers.size).toBe(1);
  await vi.advanceTimersByTimeAsync(1);

  expect(await fetching).toBeNull();
  expect(providers.size).toBe(0);
});

test('an outdated app hears of it before it gets the content', async () => {
  const { port } = await startServer();
  const documentId = await documentSaying(port, 'content', 'viewer');
  const { socket } = await socketTo(port, CONTENT_SCHEMA_VERSION - 1);
  const onOutdated = vi.fn();

  const doc = await fetchAs(other, documentId, socket, { onOutdated });

  expect(onOutdated).toHaveBeenCalledWith(CONTENT_SCHEMA_VERSION);
  doc?.destroy();
});
