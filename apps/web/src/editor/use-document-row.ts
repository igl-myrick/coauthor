import type { Uuid } from '@coauthor/shared';
import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import { useLiveQuery } from 'dexie-react-hooks';

/**
 * A document's row on this device: `undefined` while loading, `null` when it isn't here.
 * `useLiveQuery` keeps its last result while a new query runs, so the previous document's
 * row is never handed out for a new ID.
 */
export function useDocumentRow(
  db: LocalDatabase,
  documentId: Uuid,
): DocumentRecord | null | undefined {
  const result = useLiveQuery(
    async () => ({ documentId, row: (await db.documents.get(documentId)) ?? null }),
    [db, documentId],
  );
  return result?.documentId === documentId ? result.row : undefined;
}
