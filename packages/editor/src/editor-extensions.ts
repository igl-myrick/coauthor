import type { Extensions } from '@tiptap/core';
import { Collaboration } from '@tiptap/extension-collaboration';
import type * as Y from 'yjs';
import { BlockDirection } from './block-direction';
import { CommentHighlights } from './comment-highlights';
import { CommentTracking, type CommentTrackingOptions } from './comment-tracking';
import { CONTENT_FIELD, contentExtensions } from './content-extensions';
import { PresenceCursors, type PresenceCursorsOptions } from './presence-cursors';
import { ReadOnlyContent } from './read-only-content';
import { ReadOnlySelection } from './read-only-selection';
import { SelectedLines } from './selected-lines';
import { TextRecording } from './text-recording';
import { UndoLastBlock } from './undo-last-block';

/**
 * The extensions an editor uses: the content schema bound to `doc`'s content fragment. The
 * binding adds no node, mark or attribute, so it is not a schema change and leaves
 * `CONTENT_SCHEMA_VERSION` alone; so does reading with the keyboard. Undo and redo come from the
 * binding (Yjs undo, which only undoes this editor's own changes); the schema turns Tiptap's own
 * history off.
 */
export function editorExtensions(
  doc: Y.Doc,
  presence?: PresenceCursorsOptions,
  comments?: CommentTrackingOptions,
): Extensions {
  const extensions: Extensions = [
    ...contentExtensions,
    Collaboration.configure({ document: doc, field: CONTENT_FIELD }),
    UndoLastBlock,
    ReadOnlyContent,
    ReadOnlySelection,
    BlockDirection,
    SelectedLines,
    // Never optional: text whose move isn't recorded is lost to its comments (docs/adr/0006).
    TextRecording,
  ];
  // Other people's carets, when there is presence to draw them from, and comment threads, when
  // there are comments; also no schema change.
  if (presence !== undefined) extensions.push(PresenceCursors.configure(presence));
  if (comments !== undefined) {
    // Highlights read where tracking placed each thread; their priority puts them after it.
    extensions.push(CommentTracking.configure(comments), CommentHighlights);
  }
  return extensions;
}
