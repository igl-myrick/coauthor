import type { Uuid } from '@coauthor/shared';
import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';

/**
 * A document's row on this device: `undefined` while loading, `null` when it isn't here.
 * Never the previous document's row for a new ID.
 */
export function useDocumentRow(
  db: LocalDatabase,
  documentId: Uuid,
): DocumentRecord | null | undefined {
  return useKeyedLiveQuery(documentId, async () => (await db.documents.get(documentId)) ?? null, [
    db,
  ]);
}
