import type { Role, Uuid } from '@coauthor/shared';
import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type * as Y from 'yjs';
import { CopyRefusedError, CopySaveError, makeCopy } from './make-copy';

/**
 * Makes a copy of the open document from the document menu (copies design, "The copy flow"):
 * one at a time, and `onCopied` with the copy's ID only while the screen is still there. A
 * failure is kept, as words for the `copy-failed` banner, until dismissed or the next copy.
 */
export function useMakeCopy({
  db,
  supabase,
  document,
  source,
  role,
  announce,
  onCopied,
}: {
  db: LocalDatabase;
  supabase: SupabaseClient;
  document: DocumentRecord;
  /** The open content, once loaded. */
  source: Y.Doc | null;
  role: Role | null;
  announce: (text: string) => void;
  onCopied: (copyId: Uuid) => void;
}): { copying: boolean; failure: string | null; copy: () => void; dismiss: () => void } {
  const [copying, setCopying] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // A ref as well as state: a second choice in the same event must see the first.
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const copy = useCallback(() => {
    if (running.current || source === null) return;
    running.current = true;
    setCopying(true);
    setFailure(null);
    announce('Making a copy');
    makeCopy({ db, supabase, sourceId: document.id, title: document.title, source })
      .then(
        (copyId) => {
          if (mounted.current) onCopied(copyId);
        },
        (error: unknown) => {
          if (!(error instanceof CopyRefusedError)) console.warn('Making a copy failed', error);
          if (!mounted.current) return;
          setFailure(
            error instanceof CopyRefusedError
              ? role === null
                ? 'You no longer have access to this document'
                : 'The owner has turned off copying'
              : error instanceof CopySaveError
                ? "Couldn't make a copy on this device."
                : "Couldn't make a copy. Check your connection and try again.",
          );
        },
      )
      .finally(() => {
        running.current = false;
        if (mounted.current) setCopying(false);
      });
  }, [db, supabase, document.id, document.title, source, role, announce, onCopied]);

  const dismiss = useCallback(() => {
    setFailure(null);
  }, []);

  return { copying, failure, copy, dismiss };
}
