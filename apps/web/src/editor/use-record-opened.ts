import type { Uuid } from '@coauthor/shared';
import { recordOpened, type LocalDatabase } from '@coauthor/sync';
import { useEffect } from 'react';

/**
 * Records, for Recent, that the user opened this document: once each time its screen opens,
 * offline too. `recordOpened` leaves out a document in Trash. A failure is only logged, since
 * it must not get in the way of reading.
 */
export function useRecordOpened(db: LocalDatabase, documentId: Uuid): void {
  useEffect(() => {
    recordOpened(db, documentId).catch((error: unknown) => {
      console.warn('Recording an opened document failed', error);
    });
  }, [db, documentId]);
}
