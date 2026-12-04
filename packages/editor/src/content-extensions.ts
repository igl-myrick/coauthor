import { getSchema, type Extensions } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { StarterKit } from '@tiptap/starter-kit';
import { HighlightColor } from './highlight-color';
import { isAllowedLinkUri } from './links';
import { TextColor, TextStyleWithColor } from './text-color';

/**
 * The V1 content schema, shared by the web app and the server. Adding nodes, marks or optional
 * attributes is fine; renaming or removing any needs an approved migration plan (CLAUDE.md).
 */
export const contentExtensions: Extensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    // Collaboration brings Yjs undo (task 2.3); Tiptap's own history would conflict with it.
    undoRedo: false,
    link: {
      openOnClick: false,
      autolink: true,
      defaultProtocol: 'https',
      isAllowedUri: (url, ctx) => ctx.defaultValidate(url) && isAllowedLinkUri(url),
    },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TextStyleWithColor,
  TextColor,
  HighlightColor,
];

export const contentSchema = getSchema(contentExtensions);

/** The `Y.XmlFragment` holding a document's content, in the `doc:{id}` Y.Doc. */
export const CONTENT_FIELD = 'default';
