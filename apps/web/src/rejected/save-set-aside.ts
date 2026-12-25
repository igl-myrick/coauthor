// Saving edits the server refused as a new document (refused edits design, §5).

import { decodeCopy } from '@coauthor/editor';
import type { Uuid } from '@coauthor/shared';
import { saveSetAside, type LocalDatabase, type RefusedEdits } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { authorizeCopy, copyTitle } from '../editor/make-copy';

/**
 * Asks the server whether copying is allowed now, then creates "Copy of {title}" from the kept
 * copy and forgets the record, together. Returns the new document's ID, or null, creating
 * nothing, when the record has gone meanwhile (another tab saved or discarded it). Throws
 * `CopyRefusedError` when the server says no, or whatever else failed; the record then stays.
 */
export async function saveAsNewDocument({
  db,
  supabase,
  edits,
  title,
}: {
  db: LocalDatabase;
  supabase: SupabaseClient;
  /** With a kept copy. */
  edits: RefusedEdits;
  /** The title of the document the edits were made in. */
  title: string;
}): Promise<Uuid | null> {
  if (edits.copy === null) throw new Error('No copy was kept of these edits');
  await authorizeCopy(supabase, edits.documentId);
  const content = decodeCopy(edits.copy);
  try {
    return await saveSetAside(db, edits.id, { title: copyTitle(title), content });
  } finally {
    content.destroy();
  }
}
