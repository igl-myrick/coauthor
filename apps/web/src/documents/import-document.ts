import { decodeHtmlFile, importHtml, type DroppedKind } from '@coauthor/editor/interchange';
import type { Uuid } from '@coauthor/shared';
import { createDocument, NotSignedInError, type LocalDatabase } from '@coauthor/sync';

/** The largest file import reads (import/export design, "Import"). */
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

/** An import that created nothing, with the words to show beside the button. */
export class ImportError extends Error {}

/**
 * An HTML file as a new document (import/export design, "Import"): its row and content saved in
 * one transaction on this device, so it works offline and an interrupted import leaves nothing.
 */
export async function importDocument(
  db: LocalDatabase,
  file: File,
): Promise<{ documentId: Uuid; dropped: DroppedKind[] }> {
  if (file.size > MAX_IMPORT_BYTES) throw new ImportError('That file is too large to import.');
  const text = decodeHtmlFile(new Uint8Array(await file.arrayBuffer()));
  if (text === null) throw new ImportError('Choose an .html file');
  const { title, content, dropped } = importHtml(text, file.name);
  try {
    const documentId = await createDocument(db, { title, content });
    return { documentId, dropped };
  } catch (error) {
    if (error instanceof NotSignedInError) throw error;
    console.warn('Importing a document failed', error);
    throw new ImportError("Couldn't import on this device.");
  } finally {
    content.destroy();
  }
}
