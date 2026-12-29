// Document state in Postgres, only through the content functions (spec §7.1). The
// database decides what may be written: a trashed or purged document stores nothing.
import type { TransactionOrigin } from '@hocuspocus/server';
import type postgres from 'postgres';
import { parseDocumentName } from '@coauthor/shared';
import * as Y from 'yjs';

/** The stored state of a document, or null when there is none (or it is purged). */
export async function fetchState(
  sql: postgres.TransactionSql,
  documentName: string,
): Promise<Uint8Array | null> {
  const name = parseDocumentName(documentName);
  if (!name) return null;
  const [row] = await sql<{ state: Uint8Array | null }[]>`
    select public.fetch_document_content(${name.documentId}, ${name.kind}) as state`;
  return row?.state ? new Uint8Array(row.state) : null;
}

/** Stores a document's full state. The database ignores it unless the document is live. */
export async function storeState(
  sql: postgres.TransactionSql,
  documentName: string,
  state: Uint8Array,
): Promise<void> {
  const name = parseDocumentName(documentName);
  if (!name) return;
  await sql`
    select public.store_document_content(
      ${name.documentId}, ${name.kind}, ${Buffer.from(state.buffer, state.byteOffset, state.byteLength)})`;
}

/**
 * How long a server may go silent while it saves before Postgres ends its transaction, so its
 * lock can't hold up another server's saves for good.
 */
const SILENT_LIMIT_MS = 30_000;

/** The save this change is part of already has it, so Hocuspocus needn't save again for it. */
const MERGE_ORIGIN = { source: 'local', skipStoreHooks: true } satisfies TransactionOrigin;

/**
 * Merges what is stored into the open document, then stores the result. Two servers run at once
 * during a deploy, and each has only its own edits (two-server saves design). Must run in a
 * transaction of its own, which holds the lock until it ends.
 */
export async function mergeAndStore(
  sql: postgres.TransactionSql,
  documentName: string,
  document: Y.Doc,
  /** Tests shorten it. */
  silentLimitMs = SILENT_LIMIT_MS,
): Promise<void> {
  if (!parseDocumentName(documentName)) return;
  // A lock on the name, as a document never saved has no row to lock. In a statement of its own:
  // one that also read would read as of before it waited.
  await sql`
    select set_config('idle_in_transaction_session_timeout', ${String(silentLimitMs)}, true),
      pg_advisory_xact_lock(hashtextextended(${documentName}, 0))`;
  const stored = await fetchState(sql, documentName);
  if (stored) Y.applyUpdate(document, stored, MERGE_ORIGIN);
  // Encoded only now: edits may have arrived while it waited.
  await storeState(sql, documentName, Y.encodeStateAsUpdate(document));
}
