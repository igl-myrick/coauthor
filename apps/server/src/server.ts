// The collaboration server (spec §7): Hocuspocus with admission checks on every
// connection, and content stored through the database's content functions.
import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor/version';
import { Database } from '@hocuspocus/extension-database';
import { Server, type Hocuspocus } from '@hocuspocus/server';
import postgres from 'postgres';
import {
  parseDocumentName,
  type DocumentKind,
  type OutdatedSchemaMessage,
  type RefusalReason,
} from '@coauthor/shared';
import { checkAccess, type Access } from './access';
import { startAccessListener, type AccessListener } from './access-listener';
import {
  DEFAULT_POOL_MAX,
  DEFAULT_RECHECK_RETRY_DELAYS,
  DEFAULT_SHUTDOWN_LIMIT_MS,
  type ServerConfig,
} from './config';
import { checkDatabase } from './database-check';
import { checkPresence } from './presence';
import { recheckDocument } from './recheck';
import { createRecheckQueue } from './recheck-queue';
import { asCollabServer, checkServerRole } from './server-role';
import { fetchState, mergeAndStore } from './storage';
import { createKeys, verifyToken } from './token';

/** What a connection carries after it is admitted. */
export type ConnectionContext = {
  userId: string;
  documentId: string;
  kind: DocumentKind;
  outdatedSchema: boolean;
  /** The client's `schemaVersion` parameter, kept so re-checks give the same answer. */
  schemaVersion: string | null;
  /** The re-check queue's generation when the admitting check ran. */
  seen: number;
};

export type CollabServer = {
  hocuspocus: Hocuspocus<ConnectionContext>;
  /** Checks the database and LISTEN on a client of its own, closed afterwards (task 3.1). */
  checkDatabase(): Promise<void>;
  /** Checks that queries run as collab_server, on the server's own pool. */
  checkRole(): Promise<void>;
  /** An `access_changed` notification for a document: re-checks its open connections. */
  notifyAccessChanged(documentId: string): void;
  /** Re-checks every open connection, after notifications may have been lost. */
  recheckAll(): void;
  /** Resolves once no re-check is running, queued or waiting to retry (tests). */
  settled(): Promise<void>;
  /** Starts listening. Resolves with the port, which matters when the config asked for 0. */
  listen(): Promise<{ port: number }>;
  /**
   * Closes the open documents' sockets, stores pending changes, then closes the database pool.
   * Changes that still can't be stored at the shutdown limit are given up, and logged.
   */
  destroy(): Promise<void>;
};

/** Hocuspocus sends a thrown error's `reason` to the client it refuses. */
class RefusedError extends Error {
  constructor(readonly reason: RefusalReason) {
    super(reason);
  }
}

/** Tells an app the server is restarting: it shows offline, and reconnects by itself. */
function closeForRestart(socket: { close(code?: number, reason?: string): void }): void {
  socket.close(1012, 'Service Restart');
}

export function createCollabServer(config: ServerConfig): CollabServer {
  const sql = postgres(config.databaseUrl, {
    max: config.databasePoolMax ?? DEFAULT_POOL_MAX,
    onnotice: () => {},
  });
  const keys = config.keys ?? createKeys(config.supabaseUrl);
  const hooks = config.testHooks;
  // Created before the server so the hooks can use it; `run` reads the server when it runs.
  const queue = createRecheckQueue({
    retryDelays: config.recheckRetryDelays ?? DEFAULT_RECHECK_RETRY_DELAYS,
    run: (documentId, final) =>
      recheckDocument(server.hocuspocus, sql, documentId, {
        closeOnFailure: final,
        ...(hooks?.failRecheck ? { failCheck: hooks.failRecheck } : {}),
      }),
  });

  const server = new Server<ConnectionContext>({
    port: config.port,
    quiet: true,
    // Shutdown belongs to whoever runs the server, not to this factory.
    stopOnSignals: false,
    debounce: config.debounce ?? 2000,
    maxDebounce: config.maxDebounce ?? 10_000,
    extensions: [
      new Database({
        fetch: ({ documentName }) => asCollabServer(sql, (tx) => fetchState(tx, documentName)),
        store: async (payload) => {
          const { instance, documentName, document } = payload;
          try {
            if (hooks?.failSave?.()) throw new Error('failSave');
            await asCollabServer(sql, (tx) => mergeAndStore(tx, documentName, document));
          } catch (error) {
            // Hocuspocus drops a document with no save scheduled once everyone has left, so
            // schedule this one again. It logs the error (failed saves design).
            if (!gaveUp) void instance.storeDocumentHooks(document, payload);
            throw error;
          }
        },
      }),
    ],
    async onAuthenticate({ token, documentName, requestParameters, connectionConfig }) {
      const userId = await verifyToken(token, keys, config.supabaseUrl);
      if (!userId) throw new RefusedError('unauthorized');
      const schemaVersion = requestParameters.get('schemaVersion');
      const documentId = parseDocumentName(documentName)?.documentId;
      const check = () =>
        asCollabServer(sql, (tx) => checkAccess(tx, userId, documentName, schemaVersion));
      let access: Access;
      let seen = queue.generation();
      try {
        access = await check();
        if (documentId !== undefined) {
          await hooks?.afterAdmissionCheck?.(documentId);
          // A change notified while the check ran may not be in what it read: check again,
          // so a connection is never admitted on access it has already lost. Bounded; a
          // change still racing after that is caught in `connected`.
          for (let i = 0; i < 3 && queue.generation() !== seen; i++) {
            seen = queue.generation();
            access = await check();
          }
        }
      } catch (error) {
        // Not a decision about the user: the client may try again later.
        console.error('collab: access check failed', { documentName, error });
        throw new RefusedError('unavailable');
      }
      if (!access.ok) throw new RefusedError(access.reason);
      connectionConfig.readOnly = access.readOnly;
      const context: ConnectionContext = {
        userId,
        documentId: access.documentId,
        kind: access.kind,
        outdatedSchema: access.outdatedSchema,
        schemaVersion,
        seen,
      };
      return context;
    },
    // Whose presence a state is comes from the connection, never the client (presence design).
    beforeHandleAwareness({ context, document, states, removedClients }) {
      if (context === undefined) return Promise.resolve();
      checkPresence({
        userId: context.userId,
        kind: context.kind,
        states,
        removedClients,
        ownerOf: (clientId) => {
          const owner = document
            .getConnections()
            .find((connection) => document.getClients(connection).has(clientId));
          return (owner?.context as ConnectionContext | undefined)?.userId ?? null;
        },
      });
      return Promise.resolve();
    },
    // Hocuspocus says only "readonly"; this tells an outdated client why (ADR 0004).
    connected({ context, connection }) {
      // Admission was under way as the sockets closed. Left connected, they would keep the
      // server from finishing, and edit on a server that is leaving.
      if (stopping) {
        closeForRestart(connection.webSocket);
        return Promise.resolve();
      }
      // Fallback for a notification between admission and joining the document: the
      // re-check it caused didn't see this connection.
      if (queue.generation() !== context.seen) queue.recheck(context.documentId);
      if (context.outdatedSchema) {
        const message: OutdatedSchemaMessage = {
          type: 'outdated_schema',
          serverVersion: CONTENT_SCHEMA_VERSION,
        };
        connection.sendStateless(JSON.stringify(message));
      }
      return Promise.resolve();
    },
  });

  function recheckAll(): void {
    // Admissions in progress didn't join a document yet, so this loop can't see them: moving
    // the generation makes them check again (`onAuthenticate`) or be re-checked (`connected`).
    queue.advance();
    const ids = new Set<string>();
    for (const name of server.hocuspocus.documents.keys()) {
      const parsed = parseDocumentName(name);
      if (parsed) ids.add(parsed.documentId);
    }
    for (const id of ids) queue.recheck(id);
  }

  /**
   * Hocuspocus's own shutdown closes each document, with a reason apps can't tell from an error,
   * and leaves the sockets open until the process ends. Closed first, they read as offline, and
   * apps resume as soon as they reconnect (server restart design).
   */
  function closeSockets(): void {
    stopping = true;
    const sockets = new Set(
      [...server.hocuspocus.documents.values()].flatMap((document) =>
        document.getConnections().map((connection) => connection.webSocket),
      ),
    );
    for (const socket of sockets) closeForRestart(socket);
  }

  let listening = false;
  /** Set once the sockets close: whoever is admitted after that is sent away. */
  let stopping = false;
  /** Set at the shutdown limit, or as the pool closes: failed saves are no longer tried again. */
  let gaveUp = false;

  /** Stores and unloads every document, or gives up at `deadline`. */
  async function stopServer(deadline: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        gaveUp = true;
        const documents = [...server.hocuspocus.documents.keys()];
        console.error('collab: stopped with documents that may be unsaved', { documents });
        resolve();
      }, deadline - Date.now());
    });
    await Promise.race([server.destroy(), limit]);
    clearTimeout(timer);
  }

  let listener: AccessListener | null = null;
  return {
    hocuspocus: server.hocuspocus,
    notifyAccessChanged: (documentId) => queue.notify(documentId),
    recheckAll,
    settled: () => queue.idle(),
    checkRole() {
      return checkServerRole(sql);
    },
    async checkDatabase() {
      // Its own client: postgres.js keeps a LISTEN connection open until its client ends.
      const checkSql = postgres(config.databaseUrl, {
        max: 1,
        connect_timeout: 10,
        onnotice: () => {},
      });
      try {
        await checkDatabase(checkSql);
      } finally {
        await checkSql.end({ timeout: 1 });
      }
    },
    async listen() {
      // Started before the WebSocket; each time it starts listening it re-checks everything
      // open, which covers connections admitted before it listened.
      listener = startAccessListener({
        databaseUrl: config.databaseUrl,
        onChange: (documentId) => queue.notify(documentId),
        onListen: recheckAll,
      });
      await server.listen(config.port);
      listening = true;
      return { port: server.address.port };
    },
    async destroy() {
      const deadline = Date.now() + (config.shutdownLimitMs ?? DEFAULT_SHUTDOWN_LIMIT_MS);
      await listener?.stop();
      listener = null;
      queue.stop();
      // Server.destroy flushes debounced stores and waits for every document to unload.
      if (listening) {
        closeSockets();
        await stopServer(deadline);
      } else server.hocuspocus.flushPendingStores();
      gaveUp = true;
      // Limited: after a connection was lost during a query, postgres.js would wait forever.
      // A save still running by now is one the shutdown has given up on.
      await sql.end({ timeout: 1 });
    },
  };
}
