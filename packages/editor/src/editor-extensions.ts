import type { Extensions } from '@tiptap/core';
import { Collaboration } from '@tiptap/extension-collaboration';
import type * as Y from 'yjs';
import { CONTENT_FIELD, contentExtensions } from './content-extensions';
import { PresenceCursors, type PresenceCursorsOptions } from './presence-cursors';
import { ReadOnlySelection } from './read-only-selection';

/**
 * The extensions an editor uses: the content schema bound to `doc`'s content fragment. The
 * binding adds no node, mark or attribute, so it is not a schema change and leaves
 * `CONTENT_SCHEMA_VERSION` alone; so does reading with the keyboard. Undo and redo come from the
 * binding (Yjs undo, which only undoes this editor's own changes); the schema turns Tiptap's own
 * history off.
 */
export function editorExtensions(doc: Y.Doc, presence?: PresenceCursorsOptions): Extensions {
  const extensions = [
    ...contentExtensions,
    Collaboration.configure({ document: doc, field: CONTENT_FIELD }),
    ReadOnlySelection,
  ];
  // Other people's carets, when there is presence to draw them from; also no schema change.
  return presence === undefined ? extensions : [...extensions, PresenceCursors.configure(presence)];
}
