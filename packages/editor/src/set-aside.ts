// Edits the server refused, kept outside the document as a finished copy (refused edits design,
// §2 and §3).

import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { CONTENT_FIELD } from './content-extensions';
import { rebuildContent } from './rebuild-content';

/**
 * A document's current content as bytes, without its history. Throws when it holds a node or mark
 * this app doesn't know, since the copy would lose it.
 */
export function encodeCopy(source: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(rebuildContent(source));
}

export function decodeCopy(copy: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, copy);
  return doc;
}

/** Whether two docs show the same content, whatever their histories. */
export function looksTheSame(a: Y.Doc, b: Y.Doc): boolean {
  return shownContent(a) === shownContent(b);
}

/** The content as text that is equal for equal content. */
function shownContent(doc: Y.Doc): string {
  const json: unknown = yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(CONTENT_FIELD));
  return JSON.stringify(json, (key, value: unknown) => {
    // Yjs gives attributes and marks in the order they were set, which nobody can see.
    if (key === 'marks' && Array.isArray(value)) {
      return [...(value as { type: string }[])].sort(byType);
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}

function byType(a: { type: string }, b: { type: string }): number {
  return a.type < b.type ? -1 : a.type > b.type ? 1 : 0;
}
