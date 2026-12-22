import { useEffect } from 'react';
import type { Uuid } from '@coauthor/shared';
import { useUiStore } from '../ui-store';

/** Clears waiting to run, by document: a mount right after an unmount cancels it. */
const pending = new Map<Uuid, ReturnType<typeof setTimeout>>();

/**
 * The import banner shows once (import/export design, "The banner"): leaving the document
 * clears its notice. The clear waits a task, so StrictMode's extra unmount and mount, which
 * happen at once, don't clear it before it is seen.
 */
export function useClearImportNotice(documentId: Uuid): void {
  const clearImportNotice = useUiStore((state) => state.clearImportNotice);
  useEffect(() => {
    clearTimeout(pending.get(documentId));
    pending.delete(documentId);
    return () => {
      pending.set(
        documentId,
        setTimeout(() => {
          pending.delete(documentId);
          clearImportNotice(documentId);
        }, 0),
      );
    };
  }, [documentId, clearImportNotice]);
}
