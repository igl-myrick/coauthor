// The collaboration server (spec §7): Hocuspocus with admission checks on every
// connection, and content stored through the database's content functions.
import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import { Database } from '@hocuspocus/extension-database';
import { Server, type Hocuspocus } from '@hocuspocus/server';
import postgres from 'postgres';
import { checkAccess, type Access, type Refusal } from './access';
import type { ServerConfig } from './config';
import type { DocumentKind } from './document-name';
import { fetchState, storeState } from './storage';
import { createKeys, verifyToken } from './token';

/** What a connection carries after it is admitted. */
export type ConnectionContext = {
  userId: string;
  documentId: string;
  kind: DocumentKind;
  outdatedSchema: boolean;
};

export type CollabServer = {
  hocuspocus: Hocuspocus<ConnectionContext>;
  /** Starts listening. Resolves with the port, which matters when the config asked for 0. */
  listen(): Promise<{ port: number }>;
  /** Stores pending changes, closes every connection, then closes the database pool. */
  destroy(): Promise<void>;
};

/**
 * Why a connection is refused: an access decision, or `unavailable` when the access check
 * itself failed (the database could not be reached), which a client may retry.
 */
export type RefusalReason = Refusal | 'unavailable';

/** Hocuspocus sends a thrown error's `reason` to the client it refuses. */
class RefusedError extends Error {
  constructor(readonly reason: RefusalReason) {
    super(reason);
  }
}

export function createCollabServer(config: ServerConfig): CollabServer {
  const sql = postgres(config.databaseUrl, { max: 10, onnotice: () => {} });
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
        fetch: ({ documentName }) => fetchState(sql, documentName),
        store: ({ documentName, state }) => storeState(sql, documentName, state),
      }),
    ],
    async onAuthenticate({ token, documentName, requestParameters, connectionConfig }) {
      const userId = await verifyToken(token, keys, config.supabaseUrl);
      if (!userId) throw new RefusedError('unauthorized');
      let access: Access;
      try {
        access = await checkAccess(
          sql,
          userId,
          documentName,
          requestParameters.get('schemaVersion'),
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
      };
      return context;
    },
    // Hocuspocus says only "readonly"; this tells an outdated client why (ADR 0004).
    connected({ context, connection }) {
      if (context.outdatedSchema) {
        connection.sendStateless(
          JSON.stringify({ type: 'outdated_schema', serverVersion: CONTENT_SCHEMA_VERSION }),
        );
      }
      return Promise.resolve();
    },
  });

  let listening = false;
  return {
    hocuspocus: server.hocuspocus,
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
