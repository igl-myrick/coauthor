// Fetching the server's version of a doc, to put in place of one with edits it refused (refused
// edits design, §2).

import type { DocumentKind, Uuid } from '@coauthor/shared';
import type { HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { createContentConnection } from './content-connection';

export const DEFAULT_FETCH_TIMEOUT_MS = 60_000;

/**
 * The server's version of a doc, over a read-only connection of its own, or null if it couldn't be
 * had: the user may write it, was refused, or has no session, or the connection dropped or took too
 * long. Nobody sees the user there, and it sends the server no content. The caller destroys the doc.
 */
export function fetchServerVersion(options: {
  documentId: Uuid;
  kind: DocumentKind;
  socket: HocuspocusProviderWebsocket;
  getToken: () => Promise<string | null>;
  onOutdated: (serverVersion: number) => void;
  timeoutMs?: number;
}): Promise<Y.Doc | null> {
  const { documentId, kind, socket, getToken, onOutdated } = options;
  return new Promise((resolve) => {
    const doc = new Y.Doc();
    const connection = createContentConnection({
      documentId,
      kind,
      doc,
      socket,
      // As in the content manager: without a session, pause rather than send an empty token.
      getToken: async () => {
        const token = await getToken();
        if (token === null) connection.pause();
        return token;
      },
      onOutdated,
    });
    const timer = setTimeout(() => {
      finish(null);
    }, options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS);

    function finish(fetched: Y.Doc | null): void {
      clearTimeout(timer);
      connection.close();
      if (fetched === null) doc.destroy();
      resolve(fetched);
    }

    connection.subscribe(() => {
      const state = connection.getState();
      switch (state.kind) {
        case 'waiting':
        case 'connecting':
          return;
        case 'connected':
          // A server that takes edits has refused none.
          if (!state.readOnly) finish(null);
          // Its answer is in the doc by now, all of it.
          else if (state.synced) finish(doc);
          return;
        case 'offline':
        case 'paused':
        case 'unavailable':
        case 'refused':
          // The connection would try again by itself; whoever asked does that.
          finish(null);
      }
    });
    connection.start();
  });
}
