// The collaboration server (spec §7): Hocuspocus with admission checks on every
// connection, and content stored through the database's content functions.
import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor/version';
import { Database } from '@hocuspocus/extension-database';
import { Server, type Hocuspocus } from '@hocuspocus/server';
import postgres from 'postgres';
import type { DocumentKind, OutdatedSchemaMessage, RefusalReason } from '@coauthor/shared';
import { checkAccess, type Access } from './access';
import { DEFAULT_POOL_MAX, type ServerConfig } from './config';
import { checkDatabase } from './database-check';
import { checkPresence } from './presence';
import { recheckDocument } from './recheck';
import { asCollabServer, checkServerRole } from './server-role';
import { fetchState, storeState } from './storage';
import { createKeys, verifyToken } from './token';

/** What a connection carries after it is admitted. */
export type ConnectionContext = {
  userId: string;
  documentId: string;
  kind: DocumentKind;
  outdatedSchema: boolean;
  /** The client's `schemaVersion` parameter, kept so re-checks give the same answer. */
  schemaVersion: string | null;
};

export type CollabServer = {
  hocuspocus: Hocuspocus<ConnectionContext>;
  /** Checks the database and LISTEN on a client of its own, closed afterwards (task 3.1). */
  checkDatabase(): Promise<void>;
  /** Checks that queries run as collab_server, on the server's own pool. */
  checkRole(): Promise<void>;
  /** Re-checks the open connections on a document (spec §7.2). Resolves true if all were checked. */
  recheckDocument(documentId: string): Promise<boolean>;
  /** Starts listening. Resolves with the port, which matters when the config asked for 0. */
  listen(): Promise<{ port: number }>;
  /** Stores pending changes, closes every connection, then closes the database pool. */
  destroy(): Promise<void>;
};

/** Hocuspocus sends a thrown error's `reason` to the client it refuses. */
class RefusedError extends Error {
  constructor(readonly reason: RefusalReason) {
    super(reason);
  }
}

export function createCollabServer(config: ServerConfig): CollabServer {
  const sql = postgres(config.databaseUrl, {
    max: config.databasePoolMax ?? DEFAULT_POOL_MAX,
    onnotice: () => {},
  });
  const keys = config.keys ?? createKeys(config.supabaseUrl);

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
        store: ({ documentName, state }) =>
          asCollabServer(sql, (tx) => storeState(tx, documentName, state)),
      }),
    ],
    async onAuthenticate({ token, documentName, requestParameters, connectionConfig }) {
      const userId = await verifyToken(token, keys, config.supabaseUrl);
      if (!userId) throw new RefusedError('unauthorized');
      const schemaVersion = requestParameters.get('schemaVersion');
      let access: Access;
      try {
        access = await asCollabServer(sql, (tx) =>
          checkAccess(tx, userId, documentName, schemaVersion),
        );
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

  let listening = false;
  return {
    hocuspocus: server.hocuspocus,
    recheckDocument(documentId) {
      return recheckDocument(server.hocuspocus, sql, documentId, { closeOnFailure: false });
    },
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
      await server.listen(config.port);
      listening = true;
      return { port: server.address.port };
    },
    async destroy() {
      // Server.destroy flushes debounced stores and waits for every document to unload.
      if (listening) await server.destroy();
      else server.hocuspocus.flushPendingStores();
      await sql.end();
    },
  };
}
