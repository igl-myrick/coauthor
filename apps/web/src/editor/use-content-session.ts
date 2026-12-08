import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { useEffect, useState } from 'react';
import type * as Y from 'yjs';
import { openContentSession } from './content-session';

export type ContentState =
  { status: 'loading' } | { status: 'loaded'; doc: Y.Doc } | { status: 'failed' };

/**
 * Opens the document's content session while mounted and closes it on unmount or when the
 * document changes. The doc is handed out only once its stored content is in it.
 */
export function useContentSession(db: LocalDatabase, documentId: Uuid): ContentState {
  const [state, setState] = useState<{ key: string; value: ContentState }>({
    key: documentId,
    value: { status: 'loading' },
  });

  useEffect(() => {
    const session = openContentSession(db, documentId);
    let current = true;
    session.loaded.then(
      () => {
        if (current) setState({ key: documentId, value: { status: 'loaded', doc: session.doc } });
      },
      (error: unknown) => {
        if (!current) return;
        console.warn('Opening document content failed', error);
        setState({ key: documentId, value: { status: 'failed' } });
      },
    );
    return () => {
      current = false;
      session.close();
    };
  }, [db, documentId]);

  // A state left from the previous document is never handed out.
  return state.key === documentId ? state.value : { status: 'loading' };
}
