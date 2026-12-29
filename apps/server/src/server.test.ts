import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
  type AuthorizedScope,
} from '@hocuspocus/provider';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import * as Y from 'yjs';
import type { ServerConfig } from './config';
import { createCollabServer, type CollabServer } from './server';
import {
  adminSql,
  createSignedInUser,
  purgeDocument,
  restoreDocument,
  revokeGrant,
  seedDocument,
  seedGrant,
  serverDatabaseUrl,
  setGrantRole,
  supabaseUrl,
  trashDocument,
} from './test/local';

type User = { id: string; token: string };

/** One client: its provider and doc, and what the server told it. */
type Client = {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  scope?: AuthorizedScope;
  refusal?: string;
  stateless: string[];
  /** Reasons of Closes the server sent for this document. */
  closes: string[];
};

const open: { destroy(): void }[] = [];
let server: CollabServer | undefined;
let url = '';

async function startServer(
  opts: Pick<
    ServerConfig,
    'debounce' | 'maxDebounce' | 'recheckRetryDelays' | 'shutdownLimitMs' | 'testHooks'
  > = {},
) {
  server = createCollabServer({
    databaseUrl: serverDatabaseUrl,
    supabaseUrl,
    port: 0,
    ...opts,
    debounce: opts.debounce ?? 0,
    maxDebounce: opts.maxDebounce ?? 0,
  });
  const { port } = await server.listen();
  url = `ws://127.0.0.1:${port}`;
}

function connect(
  name: string,
  token: string,
  opts: {
    schemaVersion?: string | null;
    socket?: HocuspocusProviderWebsocket;
    /** Reuses another client's Yjs client ID (and so its presence client ID). */
    clientId?: number;
    /** Another server than the one `startServer` started. */
    url?: string;
  } = {},
): Client {
  const version =
    opts.schemaVersion === undefined ? String(CONTENT_SCHEMA_VERSION) : opts.schemaVersion;
  const doc = new Y.Doc();
  if (opts.clientId !== undefined) doc.clientID = opts.clientId;
  const client: Client = { doc, stateless: [], closes: [], provider: undefined as never };
  const base = opts.url ?? url;
  const socket =
    opts.socket ??
    new HocuspocusProviderWebsocket({
      url: version === null ? base : `${base}?schemaVersion=${encodeURIComponent(version)}`,
    });
  client.provider = new HocuspocusProvider({
    websocketProvider: socket,
    name,
    document: doc,
    token: () => token,
    onAuthenticated: ({ scope }) => (client.scope = scope),
    onAuthenticationFailed: ({ reason }) => (client.refusal = reason),
    onStateless: ({ payload }) => client.stateless.push(payload),
    onClose: ({ event }) => {
      // The socket's own close comes here too; only the server's per-document Close counts.
      if (socket.status === WebSocketStatus.Connected) client.closes.push(event.reason);
    },
  });
  client.provider.attach();
  open.push(client.provider);
  if (!opts.socket) open.push(socket);
  return client;
}

async function synced(client: Client): Promise<void> {
  await vi.waitFor(() => expect(client.provider.isSynced).toBe(true));
}

/** The text stored for a document, as a fresh Y.Doc reads it ('' when nothing is stored). */
async function storedText(docId: string, kind: 'content' | 'comments' = 'content') {
  const [r] = await adminSql<{ s: Uint8Array | null }[]>`
    select public.fetch_document_content(${docId}, ${kind}) as s`;
  const doc = new Y.Doc();
  if (r?.s) Y.applyUpdate(doc, r.s);
  return doc.getText('t').toJSON();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let owner: User;
let editor: User;
let commenter: User;
let viewer: User;
let stranger: User;

beforeAll(async () => {
  owner = await createSignedInUser();
  editor = await createSignedInUser();
  commenter = await createSignedInUser();
  viewer = await createSignedInUser();
  stranger = await createSignedInUser();
});

afterEach(async () => {
  for (const o of open.splice(0)) o.destroy();
  await server?.destroy();
  server = undefined;
});

/** A document of the owner's, shared with the editor, commenter and viewer. */
async function sharedDocument(): Promise<string> {
  const docId = await seedDocument(owner.id);
  await seedGrant(docId, editor.id, 'editor');
  await seedGrant(docId, commenter.id, 'commenter');
  await seedGrant(docId, viewer.id, 'viewer');
  return docId;
}

describe('collaboration server', () => {
  it("an editor's edit is stored and read back by a new client", async () => {
    await startServer();
    const docId = await sharedDocument();
    const first = connect(`doc:${docId}`, editor.token);
    await synced(first);
    expect(first.scope).toBe('read-write');
    first.doc.getText('t').insert(0, 'hello');
    await vi.waitFor(async () => expect(await storedText(docId)).toBe('hello'));
    first.provider.destroy();

    const second = connect(`doc:${docId}`, viewer.token);
    await synced(second);
    expect(second.doc.getText('t').toJSON()).toBe('hello');
  });

  it("a viewer's edit is not stored", async () => {
    await startServer();
    const docId = await sharedDocument();
    const ownerClient = connect(`doc:${docId}`, owner.token);
    const viewerClient = connect(`doc:${docId}`, viewer.token);
    await Promise.all([synced(ownerClient), synced(viewerClient)]);
    expect(viewerClient.scope).toBe('readonly');

    viewerClient.doc.getText('t').insert(0, 'viewer');
    // A later edit by the owner, stored after the viewer's would have been.
    await sleep(100);
    ownerClient.doc.getText('t').insert(0, 'owner');
    await vi.waitFor(async () => expect(await storedText(docId)).toContain('owner'));
    expect(await storedText(docId)).toBe('owner');
    expect(ownerClient.doc.getText('t').toJSON()).toBe('owner');
  });

  it('a refused connection receives its reason', async () => {
    await startServer();
    const docId = await sharedDocument();
    const outsider = connect(`doc:${docId}`, stranger.token);
    const badToken = connect(`doc:${docId}:comments`, 'not-a-token');
    await vi.waitFor(() => {
      expect(outsider.refusal).toBe('forbidden');
      expect(badToken.refusal).toBe('unauthorized');
    });
    expect(outsider.scope).toBeUndefined();
  });

  it('an edit after trash is not stored', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, owner.token);
    await synced(client);
    client.doc.getText('t').insert(0, 'before');
    await vi.waitFor(async () => expect(await storedText(docId)).toBe('before'));

    await trashDocument(docId);
    client.doc.getText('t').insert(0, 'after ');
    // store_document_content refuses a trashed document; nothing marks the refusal from
    // outside, so give the store time to run.
    await sleep(500);
    expect(await storedText(docId)).toBe('before');
  });

  it('a content edit sets content_edited_at', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    client.doc.getText('t').insert(0, 'x');
    await vi.waitFor(async () => {
      const [d] = await adminSql<{ at: Date | null }[]>`
        select content_edited_at as at from public.documents where id = ${docId}`;
      expect(d?.at).toBeInstanceOf(Date);
    });
  });

  it("the owner reads a trashed document's content", async () => {
    await startServer();
    const docId = await sharedDocument();
    const seed = new Y.Doc();
    seed.getText('t').insert(0, 'kept');
    await adminSql`select public.store_document_content(
      ${docId}, 'content', ${Buffer.from(Y.encodeStateAsUpdate(seed))})`;
    await trashDocument(docId);

    const client = connect(`doc:${docId}`, owner.token);
    await synced(client);
    expect(client.scope).toBe('readonly');
    expect(client.doc.getText('t').toJSON()).toBe('kept');
  });

  it('an outdated client gets outdated_schema and is read-only', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token, { schemaVersion: '0' });
    await synced(client);
    expect(client.scope).toBe('readonly');
    await vi.waitFor(() => expect(client.stateless).toHaveLength(1));
    expect(JSON.parse(client.stateless[0]!)).toEqual({
      type: 'outdated_schema',
      serverVersion: CONTENT_SCHEMA_VERSION,
    });

    const current = connect(`doc:${docId}`, editor.token);
    await synced(current);
    await sleep(100);
    expect(current.stateless).toEqual([]);
  });

  it("a commenter's two connections get their own modes", async () => {
    await startServer();
    const docId = await sharedDocument();
    const socket = new HocuspocusProviderWebsocket({
      url: `${url}?schemaVersion=${CONTENT_SCHEMA_VERSION}`,
    });
    open.push(socket);
    const content = connect(`doc:${docId}`, commenter.token, { socket });
    const comments = connect(`doc:${docId}:comments`, commenter.token, { socket });
    await Promise.all([synced(content), synced(comments)]);
    expect(content.scope).toBe('readonly');
    expect(comments.scope).toBe('read-write');

    comments.doc.getText('t').insert(0, 'a comment');
    await vi.waitFor(async () => expect(await storedText(docId, 'comments')).toBe('a comment'));
  });

  it('two clients converge through the server', async () => {
    await startServer();
    const docId = await sharedDocument();
    const a = connect(`doc:${docId}`, owner.token);
    const b = connect(`doc:${docId}`, editor.token);
    await Promise.all([synced(a), synced(b)]);

    // Same position, same tick: neither has seen the other's insert.
    a.doc.getText('t').insert(0, 'AAA');
    b.doc.getText('t').insert(0, 'BBB');
    await vi.waitFor(() => {
      expect(a.doc.getText('t').length).toBe(6);
      expect(b.doc.getText('t').toJSON()).toEqual(a.doc.getText('t').toJSON());
    });

    const merged = a.doc.getText('t').toJSON();
    await vi.waitFor(async () => expect(await storedText(docId)).toBe(merged));
    const c = connect(`doc:${docId}`, viewer.token);
    await synced(c);
    expect(c.doc.getText('t').toJSON()).toBe(merged);
  });

  it('a database failure refuses as unavailable, and is logged', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      server = createCollabServer({
        databaseUrl: 'postgresql://collab_server:x@127.0.0.1:1/postgres',
        supabaseUrl,
        port: 0,
      });
      const { port } = await server.listen();
      url = `ws://127.0.0.1:${port}`;
      const client = connect(`doc:${await sharedDocument()}`, owner.token);
      await vi.waitFor(() => expect(client.refusal).toBe('unavailable'));
      expect(errors).toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  it('destroy flushes pending stores', async () => {
    await startServer({ debounce: 60_000, maxDebounce: 60_000 });
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    client.doc.getText('t').insert(0, 'unsaved');
    const name = `doc:${docId}`;
    await vi.waitFor(() =>
      expect(server!.hocuspocus.documents.get(name)?.getText('t').toJSON()).toBe('unsaved'),
    );
    expect(await storedText(docId)).toBe('');

    await server!.destroy();
    server = undefined;
    expect(await storedText(docId)).toBe('unsaved');
  });

  /** A socket for several clients, and the codes it was closed with. */
  function sharedSocket(delays: { delay?: number; minDelay?: number; maxDelay?: number } = {}) {
    const socket = new HocuspocusProviderWebsocket({
      url: `${url}?schemaVersion=${CONTENT_SCHEMA_VERSION}`,
      ...delays,
    });
    const codes: number[] = [];
    socket.on('close', ({ event }: { event: { code: number } }) => codes.push(event.code));
    open.push(socket);
    return { socket, codes };
  }

  it('destroy closes the sockets, not each document', async () => {
    await startServer({ debounce: 60_000, maxDebounce: 60_000 });
    const docId = await sharedDocument();
    const { socket, codes } = sharedSocket();
    const content = connect(`doc:${docId}`, owner.token, { socket });
    const comments = connect(`doc:${docId}:comments`, owner.token, { socket });
    await synced(content);
    await synced(comments);
    content.doc.getText('t').insert(0, 'unsaved');
    const name = `doc:${docId}`;
    await vi.waitFor(() =>
      expect(server!.hocuspocus.documents.get(name)?.getText('t').toJSON()).toBe('unsaved'),
    );

    await server!.destroy();
    server = undefined;
    // An app reads this as offline, and reconnects by itself (task 5.11).
    await vi.waitFor(() => expect(codes[0]).toBe(1012));
    expect(codes.filter((code) => code === 1012)).toHaveLength(1);
    expect(content.closes).toEqual([]);
    expect(comments.closes).toEqual([]);
    expect(await storedText(docId)).toBe('unsaved');
  });

  it('a server shutting down admits nobody', async () => {
    await startServer({ debounce: 60_000, maxDebounce: 60_000 });
    const docId = await sharedDocument();
    const { socket, codes } = sharedSocket({ delay: 50, minDelay: 50, maxDelay: 50 });
    const client = connect(`doc:${docId}`, editor.token, { socket });
    await synced(client);

    let asked = 0;
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    server!.hocuspocus.configuration.extensions.push({
      onConnect: () => {
        asked += 1;
        return Promise.resolve();
      },
      onStoreDocument: () => released,
    });
    client.doc.getText('t').insert(0, 'unsaved');
    const name = `doc:${docId}`;
    await vi.waitFor(() =>
      expect(server!.hocuspocus.documents.get(name)?.getText('t').toJSON()).toBe('unsaved'),
    );

    const stopping = server!.destroy();
    server = undefined;
    try {
      // The first close is the shutdown; the next is a reconnect the server didn't take.
      await vi.waitFor(() => expect(codes.length).toBeGreaterThan(1));
      expect(codes[0]).toBe(1012);
      expect(asked).toBe(0);
    } finally {
      release();
      await stopping;
    }
  });

  it('someone still being admitted as the server shuts down is sent away', async () => {
    let admit = () => {};
    const admitted = new Promise<void>((resolve) => (admit = resolve));
    let held = '';
    let holding = false;
    await startServer({
      debounce: 60_000,
      maxDebounce: 60_000,
      testHooks: {
        afterAdmissionCheck: async (documentId) => {
          if (documentId !== held) return;
          holding = true;
          await admitted;
        },
      },
    });
    const open1 = await sharedDocument();
    held = await sharedDocument();
    const first = connect(`doc:${open1}`, editor.token);
    await synced(first);

    // The first document's save is held too, so the shutdown is still going on.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    server!.hocuspocus.configuration.extensions.push({ onStoreDocument: () => released });
    first.doc.getText('t').insert(0, 'unsaved');
    const name = `doc:${open1}`;
    await vi.waitFor(() =>
      expect(server!.hocuspocus.documents.get(name)?.getText('t').toJSON()).toBe('unsaved'),
    );
    const { socket, codes } = sharedSocket();
    const late = connect(`doc:${held}`, editor.token, { socket });
    await vi.waitFor(() => expect(holding).toBe(true));

    let stopped = false;
    const stopping = server!.destroy().then(() => (stopped = true));
    server = undefined;
    try {
      admit();
      await vi.waitFor(() => expect(codes[0]).toBe(1012));
      expect(late.closes).toEqual([]);
      release();
      // Left connected, they would keep the server from ever finishing.
      await vi.waitFor(() => expect(stopped).toBe(true));
    } finally {
      admit();
      release();
      socket.destroy();
      await stopping;
    }
  });
});

// During a deploy the old server and the new one both run (two-server saves design).
describe('two servers', () => {
  it.each(['content', 'comments'] as const)("keep each other's saves: %s", async (kind) => {
    await startServer();
    const docId = await sharedDocument();
    const name = kind === 'content' ? `doc:${docId}` : `doc:${docId}:comments`;
    const next = createCollabServer({
      databaseUrl: serverDatabaseUrl,
      supabaseUrl,
      port: 0,
      debounce: 0,
      maxDebounce: 0,
    });
    try {
      const { port } = await next.listen();
      const ana = connect(name, owner.token);
      const ben = connect(name, editor.token, { url: `ws://127.0.0.1:${port}` });
      await Promise.all([synced(ana), synced(ben)]);

      ana.doc.getText('t').insert(0, 'ANA ');
      await vi.waitFor(async () => expect(await storedText(docId, kind)).toBe('ANA '));
      ana.provider.destroy();
      await server!.destroy();
      server = undefined;

      ben.doc.getText('t').insert(0, 'BEN ');
      await vi.waitFor(async () => expect(await storedText(docId, kind)).toContain('BEN'));
      expect(await storedText(docId, kind)).toContain('ANA');
      await vi.waitFor(() => expect(ben.doc.getText('t').toJSON()).toContain('ANA'));
    } finally {
      await next.destroy();
    }
  });

  it('a shutdown whose last save merges something does not wait for another', async () => {
    await startServer({ debounce: 60_000, maxDebounce: 60_000 });
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    const elsewhere = new Y.Doc();
    elsewhere.getText('t').insert(0, 'ELSEWHERE ');
    await adminSql`select public.store_document_content(
      ${docId}, 'content', ${Buffer.from(Y.encodeStateAsUpdate(elsewhere))})`;
    let saves = 0;
    server!.hocuspocus.configuration.extensions.push({
      afterStoreDocument: () => {
        saves += 1;
        return Promise.resolve();
      },
    });
    client.doc.getText('t').insert(0, 'HERE ');
    await vi.waitFor(() =>
      expect(server!.hocuspocus.documents.get(`doc:${docId}`)?.getText('t').toJSON()).toContain(
        'HERE',
      ),
    );

    const stopping = server!.destroy();
    server = undefined;
    await stopping;
    expect(await storedText(docId)).toContain('ELSEWHERE');
    expect(await storedText(docId)).toContain('HERE');
    expect(saves).toBe(1);
  }, 10_000);
});

/** Holds a document's save lock, so its saves wait. Resolves once held, with its release. */
async function holdLock(name: string): Promise<() => Promise<unknown>> {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = () => {};
  const holding = new Promise<void>((resolve) => (held = resolve));
  const lock = adminSql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`;
    held();
    await released;
  });
  await Promise.race([holding, lock]);
  return () => {
    release();
    return lock;
  };
}

// Hocuspocus keeps a document only while a save is scheduled (failed saves design).
describe('a save that fails', () => {
  let failing = true;
  let failures = 0;
  let errors: MockInstance<typeof console.error>;

  beforeEach(() => {
    failing = true;
    failures = 0;
    errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    failing = false;
    // Here, not in the file's own hook, which runs later: what it logs is expected too.
    await server?.destroy();
    server = undefined;
    errors.mockRestore();
  });

  const failSave = () => {
    if (failing) failures += 1;
    return failing;
  };

  /** A document someone is editing, on a server whose saves fail. */
  async function edited(opts: { debounce: number; shutdownLimitMs?: number }) {
    await startServer({ maxDebounce: 60_000, testHooks: { failSave }, ...opts });
    const docId = await sharedDocument();
    const name = `doc:${docId}`;
    const client = connect(name, editor.token);
    await synced(client);
    client.doc.getText('t').insert(0, 'edit');
    await vi.waitFor(() =>
      expect(server!.hocuspocus.documents.get(name)?.getText('t').toJSON()).toBe('edit'),
    );
    return { docId, name, client };
  }

  it('is tried again after the last person leaves', async () => {
    const { docId, name, client } = await edited({ debounce: 100 });
    await vi.waitFor(() => expect(failures).toBeGreaterThan(0));
    client.provider.destroy();
    // Hocuspocus has seen them leave.
    await vi.waitFor(() =>
      expect(server!.hocuspocus.documents.get(name)?.getConnectionsCount() ?? 0).toBe(0),
    );
    failing = false;
    await vi.waitFor(async () => expect(await storedText(docId)).toBe('edit'));
    await vi.waitFor(() => expect(server!.hocuspocus.documents.has(name)).toBe(false));
  });

  it('is tried again when their leaving started it', async () => {
    const { docId, name, client } = await edited({ debounce: 500 });
    client.provider.destroy();
    await vi.waitFor(() => expect(failures).toBeGreaterThan(0));
    failing = false;
    await vi.waitFor(async () => expect(await storedText(docId)).toBe('edit'), { timeout: 3000 });
    await vi.waitFor(() => expect(server!.hocuspocus.documents.has(name)).toBe(false));
  });

  it('is tried again while people stay, with what they typed since', async () => {
    const { docId, name, client } = await edited({ debounce: 100 });
    await vi.waitFor(() => expect(failures).toBeGreaterThan(0));
    client.doc.getText('t').insert(4, ' more');
    await vi.waitFor(() =>
      expect(server!.hocuspocus.documents.get(name)?.getText('t').toJSON()).toBe('edit more'),
    );
    // More than the one save the new edit schedules by itself.
    const before = failures;
    await vi.waitFor(() => expect(failures).toBeGreaterThan(before + 1));
    failing = false;
    await vi.waitFor(async () => expect(await storedText(docId)).toBe('edit more'));
  });

  it('is tried again during a shutdown', async () => {
    const { docId } = await edited({ debounce: 100 });
    const stopping = server!.destroy();
    server = undefined;
    await vi.waitFor(() => expect(failures).toBeGreaterThan(0));
    failing = false;
    await stopping;
    expect(await storedText(docId)).toBe('edit');
  });

  it('stores nothing once the document is trashed', async () => {
    const { docId, name } = await edited({ debounce: 100 });
    await vi.waitFor(() => expect(failures).toBeGreaterThan(0));
    await trashDocument(docId);
    failing = false;
    for (const o of open.splice(0)) o.destroy();
    await vi.waitFor(() => expect(server!.hocuspocus.documents.has(name)).toBe(false));
    expect(await storedText(docId)).toBe('');
  });

  it('that never ends keeps a shutdown waiting only up to its limit', async () => {
    failing = false;
    const docId = await sharedDocument();
    const name = `doc:${docId}`;
    const release = await holdLock(name);
    try {
      await startServer({ debounce: 60_000, maxDebounce: 60_000, shutdownLimitMs: 300 });
      const client = connect(name, editor.token);
      await synced(client);
      client.doc.getText('t').insert(0, 'edit');
      await vi.waitFor(() =>
        expect(server!.hocuspocus.documents.get(name)?.getText('t').toJSON()).toBe('edit'),
      );
      const stopping = server!.destroy();
      server = undefined;
      await stopping;
      expect(errors).toHaveBeenCalledWith('collab: stopped with documents that may be unsaved', {
        documents: [name],
      });
    } finally {
      await release();
    }
  });

  it('keeps a shutdown waiting only up to its limit', async () => {
    const { docId, name } = await edited({ debounce: 100, shutdownLimitMs: 300 });
    const stopping = server!.destroy();
    server = undefined;
    await stopping;
    expect(await storedText(docId)).toBe('');
    expect(errors).toHaveBeenCalledWith('collab: stopped with documents that may be unsaved', {
      documents: [name],
    });
  });
});

it('a database connection lost during a save loses nothing, and the server can stop', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  let release: () => Promise<unknown> = () => Promise.resolve();
  try {
    await startServer({ debounce: 100, maxDebounce: 60_000 });
    const docId = await sharedDocument();
    const name = `doc:${docId}`;
    const client = connect(name, editor.token);
    await synced(client);
    // Holds the document's lock, so the save is still under way when its connection goes.
    release = await holdLock(name);
    // An earlier test's server may still have logged something.
    errors.mockClear();
    client.doc.getText('t').insert(0, 'x');
    await vi.waitFor(async () => {
      const killed = await adminSql`
        select pg_terminate_backend(pid) from pg_locks
        where locktype = 'advisory' and not granted
          and ((classid::bigint << 32) | objid::bigint) = hashtextextended(${name}, 0)`;
      expect(killed).toHaveLength(1);
    });
    await vi.waitFor(() => expect(errors).toHaveBeenCalled());
    // The save is tried again, and would wait for the lock.
    await release();

    const stopping = server!.destroy();
    server = undefined;
    await stopping;
    expect(await storedText(docId)).toBe('x');
  } finally {
    await release();
    errors.mockRestore();
  }
}, 10_000);

describe('presence', () => {
  const cursor = (clock: number) => ({
    anchor: { type: { client: 1, clock }, assoc: 0 },
    head: { type: { client: 1, clock: clock + 1 }, assoc: 0 },
  });
  const C = cursor(2);
  const C2 = cursor(20);
  const C3 = cursor(40);

  /** What `peer` holds as `clientId`'s presence. */
  function peerState(peer: Client, clientId: number) {
    return peer.provider.awareness?.getStates().get(clientId);
  }

  /** Sets a field `times` times, raising the sender's presence clock each time. */
  function setTimes(client: Client, key: string, value: unknown, times: number) {
    for (let i = 0; i < times; i++) client.provider.setAwarenessField(key, value);
  }

  it("a state arrives stamped with the sender's user and only known fields", async () => {
    await startServer();
    const name = `doc:${await sharedDocument()}`;
    const sender = connect(name, editor.token);
    const peer = connect(name, owner.token);
    await Promise.all([synced(sender), synced(peer)]);

    sender.provider.setAwarenessField('user', { id: owner.id, name: 'Owner' });
    sender.provider.setAwarenessField('extra', 1);
    sender.provider.setAwarenessField('cursor', C);

    await vi.waitFor(() =>
      expect(peerState(peer, sender.doc.clientID)).toStrictEqual({
        user: { id: editor.id },
        cursor: C,
      }),
    );
  });

  it("a connection cannot change another user's presence", async () => {
    await startServer();
    const name = `doc:${await sharedDocument()}`;
    const victim = connect(name, owner.token);
    const peer = connect(name, editor.token);
    await Promise.all([synced(victim), synced(peer)]);
    victim.provider.setAwarenessField('cursor', C);
    await vi.waitFor(() => expect(peerState(peer, victim.doc.clientID)?.cursor).toEqual(C));

    // Its clock ends above the victim's, so Hocuspocus alone would take its state.
    const attacker = connect(name, commenter.token, { clientId: victim.doc.clientID });
    await synced(attacker);
    setTimes(attacker, 'cursor', C2, 5);
    await sleep(200);
    // Before the victim speaks again, which would win back its client ID anyway.
    expect(peerState(peer, victim.doc.clientID)).toStrictEqual({
      user: { id: owner.id },
      cursor: C,
    });

    victim.provider.setAwarenessField('cursor', C3);
    await vi.waitFor(() =>
      expect(peerState(peer, victim.doc.clientID)).toStrictEqual({
        user: { id: owner.id },
        cursor: C3,
      }),
    );
  });

  it("a connection cannot remove another user's presence", async () => {
    await startServer();
    const name = `doc:${await sharedDocument()}`;
    const victim = connect(name, owner.token);
    const peer = connect(name, editor.token);
    await Promise.all([synced(victim), synced(peer)]);
    victim.provider.setAwarenessField('cursor', C);
    await vi.waitFor(() => expect(peerState(peer, victim.doc.clientID)?.cursor).toEqual(C));

    const attacker = connect(name, commenter.token, { clientId: victim.doc.clientID });
    await synced(attacker);
    setTimes(attacker, 'cursor', C2, 5);
    attacker.provider.awareness?.setLocalState(null);
    await sleep(200);
    expect(peerState(peer, victim.doc.clientID)).toStrictEqual({
      user: { id: owner.id },
      cursor: C,
    });

    victim.provider.setAwarenessField('cursor', C3);
    await vi.waitFor(() =>
      expect(peerState(peer, victim.doc.clientID)).toStrictEqual({
        user: { id: owner.id },
        cursor: C3,
      }),
    );
  });

  it('the same user can take over their own client ID', async () => {
    await startServer();
    const name = `doc:${await sharedDocument()}`;
    const first = connect(name, editor.token);
    const peer = connect(name, owner.token);
    await Promise.all([synced(first), synced(peer)]);
    first.provider.setAwarenessField('cursor', C);
    await vi.waitFor(() => expect(peerState(peer, first.doc.clientID)?.cursor).toEqual(C));

    // A reconnect the server hasn't noticed yet: the first connection is still open.
    const second = connect(name, editor.token, { clientId: first.doc.clientID });
    await synced(second);
    setTimes(second, 'cursor', C2, 5);

    await vi.waitFor(() =>
      expect(peerState(peer, first.doc.clientID)).toStrictEqual({
        user: { id: editor.id },
        cursor: C2,
      }),
    );
  });

  it.each([
    ['a viewer', () => viewer, null],
    ['an outdated editor', () => editor, '0'],
  ] as const)("a read-only connection's presence reaches peers: %s", async (_, who, version) => {
    await startServer();
    const name = `doc:${await sharedDocument()}`;
    const sender = connect(name, who().token, version === null ? {} : { schemaVersion: version });
    const peer = connect(name, owner.token);
    await Promise.all([synced(sender), synced(peer)]);
    expect(sender.scope).toBe('readonly');

    sender.provider.setAwarenessField('cursor', C);
    await vi.waitFor(() =>
      expect(peerState(peer, sender.doc.clientID)).toStrictEqual({
        user: { id: who().id },
        cursor: C,
      }),
    );
  });

  it('presence on the comments document reaches no one', async () => {
    await startServer();
    const docId = await sharedDocument();
    const senderComments = connect(`doc:${docId}:comments`, editor.token);
    const peerComments = connect(`doc:${docId}:comments`, owner.token);
    const sender = connect(`doc:${docId}`, editor.token);
    const peer = connect(`doc:${docId}`, owner.token);
    await Promise.all([senderComments, peerComments, sender, peer].map(synced));

    senderComments.provider.setAwarenessField('cursor', C);
    sender.provider.setAwarenessField('cursor', C);
    // The same change on the content document arrives, so the comments one had time to.
    await vi.waitFor(() => expect(peerState(peer, sender.doc.clientID)?.cursor).toEqual(C));
    await sleep(100);
    expect(peerState(peerComments, senderComments.doc.clientID)).toBeUndefined();
  });

  it('a malformed cursor arrives as null with the rest of the state', async () => {
    await startServer();
    const name = `doc:${await sharedDocument()}`;
    const sender = connect(name, editor.token);
    const peer = connect(name, owner.token);
    await Promise.all([synced(sender), synced(peer)]);

    sender.provider.setAwarenessField('cursor', 'x');
    await vi.waitFor(() =>
      expect(peerState(peer, sender.doc.clientID)).toStrictEqual({
        user: { id: editor.id },
        cursor: null,
      }),
    );
  });

  it('closing a connection removes its presence for peers', async () => {
    await startServer();
    const name = `doc:${await sharedDocument()}`;
    const sender = connect(name, editor.token);
    const peer = connect(name, owner.token);
    await Promise.all([synced(sender), synced(peer)]);
    sender.provider.setAwarenessField('cursor', C);
    await vi.waitFor(() => expect(peerState(peer, sender.doc.clientID)?.cursor).toEqual(C));

    sender.provider.destroy();
    await vi.waitFor(() => expect(peerState(peer, sender.doc.clientID)).toBeUndefined());
  });
});

const ACCESS_CHANGED = JSON.stringify({ type: 'access_changed', readOnly: true });

/** Tells the server a document's access changed, as a notification would, and waits. */
async function changed(docId: string): Promise<void> {
  server!.notifyAccessChanged(docId);
  await server!.settled();
}

describe('access changes while connected', () => {
  it('a revoked editor is closed with forbidden', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    await revokeGrant(docId, editor.id);
    await changed(docId);
    await vi.waitFor(() => expect(client.closes).toEqual(['forbidden']));
  });

  it('a demoted editor becomes read-only and is told', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    await setGrantRole(docId, editor.id, 'viewer');
    await changed(docId);
    await vi.waitFor(() => expect(client.stateless).toEqual([ACCESS_CHANGED]));
    expect(client.closes).toEqual([]);

    client.doc.getText('t').insert(0, 'late');
    await sleep(200);
    expect(await storedText(docId)).not.toContain('late');
  });

  it('a promoted viewer is told to reconnect', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, viewer.token);
    await synced(client);
    await setGrantRole(docId, viewer.id, 'editor');
    await changed(docId);
    await vi.waitFor(() => expect(client.closes).toEqual(['reconnect']));
  });

  it('trash closes non-owners with trashed and keeps the owner read-only', async () => {
    await startServer();
    const docId = await sharedDocument();
    const ownerClient = connect(`doc:${docId}`, owner.token);
    const editorClient = connect(`doc:${docId}`, editor.token);
    await Promise.all([synced(ownerClient), synced(editorClient)]);
    await trashDocument(docId);
    await changed(docId);
    await vi.waitFor(() => {
      expect(editorClient.closes).toEqual(['trashed']);
      expect(ownerClient.stateless).toEqual([ACCESS_CHANGED]);
    });
    expect(ownerClient.closes).toEqual([]);
  });

  it('restore reconnects the owner', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, owner.token);
    await synced(client);
    await trashDocument(docId);
    await changed(docId);
    await vi.waitFor(() => expect(client.stateless).toEqual([ACCESS_CHANGED]));
    await restoreDocument(docId);
    await changed(docId);
    await vi.waitFor(() => expect(client.closes).toEqual(['reconnect']));
  });

  it('purge closes everyone with not_found', async () => {
    await startServer();
    const docId = await sharedDocument();
    const ownerClient = connect(`doc:${docId}`, owner.token);
    const viewerClient = connect(`doc:${docId}`, viewer.token);
    await Promise.all([synced(ownerClient), synced(viewerClient)]);
    await purgeDocument(docId);
    await changed(docId);
    await vi.waitFor(() => {
      expect(ownerClient.closes).toEqual(['not_found']);
      // purgeDocument trashes first; the listener may close the viewer on that already.
      expect(viewerClient.closes).toHaveLength(1);
    });
    expect(['trashed', 'not_found']).toContain(viewerClient.closes[0]);
  });

  it('comments connections follow their own modes', async () => {
    await startServer();
    const docId = await sharedDocument();
    const socket = new HocuspocusProviderWebsocket({
      url: `${url}?schemaVersion=${CONTENT_SCHEMA_VERSION}`,
    });
    open.push(socket);
    const content = connect(`doc:${docId}`, commenter.token, { socket });
    const comments = connect(`doc:${docId}:comments`, commenter.token, { socket });
    await Promise.all([synced(content), synced(comments)]);
    await setGrantRole(docId, commenter.id, 'viewer');
    await changed(docId);
    await vi.waitFor(() => expect(comments.stateless).toEqual([ACCESS_CHANGED]));
    expect(content.stateless).toEqual([]);
    expect(content.closes).toEqual([]);
  });

  it('an outdated client is not reconnected by an unrelated grant change', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token, { schemaVersion: '0' });
    await synced(client);
    expect(client.scope).toBe('readonly');
    await seedGrant(docId, stranger.id, 'viewer');
    await changed(docId);
    await sleep(100);
    expect(client.closes).toEqual([]);
    expect(client.stateless.map((m) => (JSON.parse(m) as { type: string }).type)).toEqual([
      'outdated_schema',
    ]);
  });

  it('unchanged access does nothing', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    await changed(docId);
    await sleep(100);
    expect(client.closes).toEqual([]);
    expect(client.stateless).toEqual([]);
  });

  it('a re-check that keeps failing closes with unavailable', async () => {
    await startServer({ recheckRetryDelays: [10, 10, 10], testHooks: { failRecheck: () => true } });
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    await changed(docId);
    await vi.waitFor(() => expect(client.closes).toEqual(['unavailable']));
  });

  it('a re-check that fails once is retried and closes nothing', async () => {
    let faults = 1;
    await startServer({
      recheckRetryDelays: [10, 10, 10],
      testHooks: { failRecheck: () => faults-- > 0 },
    });
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    await changed(docId);
    expect(faults).toBeLessThan(0);
    await sleep(100);
    expect(client.closes).toEqual([]);
  });

  it('a re-check round stops querying after its first failure', async () => {
    let checks = 0;
    await startServer({
      recheckRetryDelays: [10, 10, 10],
      testHooks: { failRecheck: () => (checks++, true) },
    });
    const docId = await sharedDocument();
    const a = connect(`doc:${docId}`, editor.token);
    const b = connect(`doc:${docId}`, owner.token);
    await Promise.all([synced(a), synced(b)]);
    await changed(docId);
    await vi.waitFor(() => {
      expect(a.closes).toEqual(['unavailable']);
      expect(b.closes).toEqual(['unavailable']);
    });
    // One check per round (four rounds), not one per connection.
    expect(checks).toBe(4);
  });

  it('a connection admitted while the listener recovers is refused', async () => {
    let docId = '';
    let raced = false;
    await startServer({
      testHooks: {
        async afterAdmissionCheck() {
          if (raced) return;
          raced = true;
          // A change whose notification was lost, then the listener's recovery.
          await adminSql.begin(async (tx) => {
            await tx`set local session_replication_role = replica`;
            await tx`
              update public.access_grants set revoked_at = now()
              where resource_id = ${docId} and principal_id = ${viewer.id} and revoked_at is null`;
          });
          server!.recheckAll();
        },
      },
    });
    docId = await sharedDocument();
    const client = connect(`doc:${docId}`, viewer.token);
    await vi.waitFor(() => expect(client.refusal).toBe('forbidden'));
    expect(client.scope).toBeUndefined();
  });

  it('a connection admitted while access changes is refused', async () => {
    let docId = '';
    let raced = false;
    await startServer({
      testHooks: {
        async afterAdmissionCheck() {
          if (raced) return;
          raced = true;
          await revokeGrant(docId, viewer.id);
          server!.notifyAccessChanged(docId);
        },
      },
    });
    docId = await sharedDocument();
    const client = connect(`doc:${docId}`, viewer.token);
    await vi.waitFor(() => expect(client.refusal).toBe('forbidden'));
    expect(client.scope).toBeUndefined();
  });
});

/** Backends listening for access changes (the server's listener). */
async function listenerBackends(): Promise<number[]> {
  const rows = await adminSql<{ pid: number }[]>`
    select pid from pg_stat_activity where query ilike 'listen%access_changed%'`;
  return rows.map((r) => r.pid);
}

describe('access_changed from Postgres', () => {
  it('a grant change reaches open connections through Postgres', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    await revokeGrant(docId, editor.id);
    await vi.waitFor(() => expect(client.closes).toEqual(['forbidden']));
  });

  it('trash through Postgres closes non-owners', async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    await trashDocument(docId);
    await vi.waitFor(() => expect(client.closes).toEqual(['trashed']));
  });

  it("after the listener's connection drops, every open connection is re-checked", async () => {
    await startServer();
    const docId = await sharedDocument();
    const client = connect(`doc:${docId}`, editor.token);
    await synced(client);
    // A change no notification announces, as if sent while the listener was down.
    await adminSql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`
        update public.access_grants set revoked_at = now()
        where resource_id = ${docId} and principal_id = ${editor.id} and revoked_at is null`;
    });
    await sleep(200);
    expect(client.closes).toEqual([]);

    await adminSql`
      select pg_terminate_backend(pid) from pg_stat_activity
      where query ilike 'listen%access_changed%'`;
    await vi.waitFor(() => expect(client.closes).toEqual(['forbidden']), { timeout: 15_000 });
  });

  it('destroy stops listening', async () => {
    const before = (await listenerBackends()).length;
    await startServer();
    await vi.waitFor(async () => expect(await listenerBackends()).toHaveLength(before + 1));
    await server!.destroy();
    server = undefined;
    await vi.waitFor(async () => expect(await listenerBackends()).toHaveLength(before));
  });
});
