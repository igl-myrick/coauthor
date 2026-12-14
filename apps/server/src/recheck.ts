// Access changes while connected (spec §7.2, access changes design): re-runs the admission
// check for a document's open connections and acts on the answer.
import type { Connection, Hocuspocus } from '@hocuspocus/server';
import type postgres from 'postgres';
import {
  documentName,
  type AccessChangedMessage,
  type CloseReason,
  type DocumentKind,
} from '@coauthor/shared';
import { checkAccess, type Access } from './access';
import type { ConnectionContext } from './server';
import { asCollabServer } from './server-role';

export type RecheckAction =
  { kind: 'none' } | { kind: 'read_only' } | { kind: 'close'; reason: CloseReason };

/** What to do with a connection whose mode is `currentReadOnly`, given a fresh check. */
export function decide(currentReadOnly: boolean, access: Access): RecheckAction {
  if (!access.ok) return { kind: 'close', reason: access.reason };
  if (access.readOnly === currentReadOnly) return { kind: 'none' };
  // Raised: updates sent while read-only were dropped and the provider won't resend them on
  // this connection, so a fresh connection syncs them (spec §7.2).
  return access.readOnly ? { kind: 'read_only' } : { kind: 'close', reason: 'reconnect' };
}

/**
 * Re-checks every open connection on a document's content and comments, and acts on each
 * answer. A check that throws is logged and leaves its connection as it is, unless
 * `closeOnFailure`, which closes it with `unavailable` (the last of the retries). Resolves
 * `true` when every connection was checked.
 */
export async function recheckDocument(
  hocuspocus: Hocuspocus<ConnectionContext>,
  sql: postgres.Sql,
  documentId: string,
  opts: { closeOnFailure: boolean; failCheck?: () => boolean },
): Promise<boolean> {
  let allChecked = true;
  // After one check fails, the rest of the round would likely wait out the same timeout one
  // by one; they count as unchecked at once.
  let failed = false;
  for (const kind of DOCUMENT_KINDS) {
    const name = documentName(documentId, kind);
    const connections = hocuspocus.documents.get(name)?.getConnections() ?? [];
    for (const connection of connections) {
      const context = connection.context as ConnectionContext;
      let access: Access;
      try {
        if (failed) throw new SkippedAfterFailure();
        if (opts.failCheck?.()) throw new Error('test fault');
        access = await asCollabServer(sql, (tx) =>
          checkAccess(tx, context.userId, name, context.schemaVersion),
        );
      } catch (error) {
        if (!(error instanceof SkippedAfterFailure)) {
          console.error('collab: re-check failed', { documentName: name, error });
        }
        failed = true;
        allChecked = false;
        if (opts.closeOnFailure) close(connection, 'unavailable');
        continue;
      }
      const action = decide(connection.readOnly, access);
      if (action.kind === 'read_only') {
        connection.readOnly = true;
        const message: AccessChangedMessage = { type: 'access_changed', readOnly: true };
        connection.sendStateless(JSON.stringify(message));
      } else if (action.kind === 'close') {
        close(connection, action.reason);
      }
    }
  }
  return allChecked;
}

const DOCUMENT_KINDS: readonly DocumentKind[] = ['content', 'comments'];

class SkippedAfterFailure extends Error {}

function close(connection: Connection, reason: CloseReason): void {
  connection.close({ code: 1000, reason });
}
