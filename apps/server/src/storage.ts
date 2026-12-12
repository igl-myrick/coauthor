// Document state in Postgres, only through the content functions (spec §7.1). The
// database decides what may be written: a trashed or purged document stores nothing.
import type postgres from 'postgres';
import { parseDocumentName } from '@coauthor/shared';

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
