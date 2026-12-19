import { prosemirrorJSONToYDoc, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import type * as Y from 'yjs';
import { CONTENT_FIELD, contentSchema } from './content-extensions';

/**
 * A fresh doc holding `source`'s current content, rebuilt through the content schema, so
 * none of the source's history (deleted text included) comes with it (spec §2, "Copies").
 */
export function rebuildContent(source: Y.Doc): Y.Doc {
  const json = yXmlFragmentToProsemirrorJSON(source.getXmlFragment(CONTENT_FIELD));
  return prosemirrorJSONToYDoc(contentSchema, json, CONTENT_FIELD);
}
