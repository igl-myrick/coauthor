import { rebuildContent } from '@coauthor/editor';
import { limitTitle, type Uuid } from '@coauthor/shared';
import { createDocument, type LocalDatabase } from '@coauthor/sync';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type * as Y from 'yjs';
import { displayTitle } from '../documents/display-title';

/** The server said no: copying is off and the caller isn't the owner, or access is gone. */
export class CopyRefusedError extends Error {
  constructor() {
    super('Copying this document was refused');
    this.name = 'CopyRefusedError';
  }
}

/** The server allowed it, but this device couldn't build or save the copy (storage full, say). */
export class CopySaveError extends Error {
  constructor(cause: unknown) {
    super('Saving the copy on this device failed', { cause });
    this.name = 'CopySaveError';
  }
}

/** "Copy of {title}", cut to the title limit between whole characters (copies design). */
export function copyTitle(title: string): string {
  return limitTitle(`Copy of ${displayTitle(title)}`);
}

/**
 * Asks the server whether the user may copy this document. Throws `CopyRefusedError` when it says
 * no, or the call's own error.
 */
export async function authorizeCopy(supabase: SupabaseClient, sourceId: Uuid): Promise<void> {
  const { data, error } = (await supabase.rpc('authorize_copy', { p_source_id: sourceId })) as {
    data: boolean | null;
    error: PostgrestError | null;
  };
  if (error !== null) throw error;
  if (data !== true) throw new CopyRefusedError();
}

/**
 * Makes a copy of a document from `source`, its content as it is on this device (unsynced
 * edits included): asks the server whether copying is allowed, rebuilds the content without
 * its history, and creates the copy with that content in one transaction (spec §7.3). Returns
 * the copy's ID. Throws `CopyRefusedError` when the server says no, or the call's own error, or
 * `CopySaveError` when this device couldn't make it.
 */
export async function makeCopy({
  db,
  supabase,
  sourceId,
  title,
  source,
}: {
  db: LocalDatabase;
  supabase: SupabaseClient;
  sourceId: Uuid;
  title: string;
  source: Y.Doc;
}): Promise<Uuid> {
  await authorizeCopy(supabase, sourceId);
  try {
    return await createDocument(db, { title: copyTitle(title), content: rebuildContent(source) });
  } catch (cause) {
    throw new CopySaveError(cause);
  }
}
