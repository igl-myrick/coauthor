import { toStoredColor, withSelectedLines, type StoredColor } from '@coauthor/editor';
import { isActive, useEditorState, type Editor } from '@tiptap/react';
import { draftFromSelection } from '../comments/start-comment';

export type BlockStyle = 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'other';

/** The formatting at the selection, as the toolbar shows it. Plain values only. */
export type ToolbarState = {
  block: BlockStyle;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  codeBlock: boolean;
  blockquote: boolean;
  /** The text color, if it is a valid stored color; else null. */
  textColor: StoredColor | null;
  /** The highlight's color; a highlight with no color reads as yellow; no highlight is null. */
  highlight: StoredColor | null;
  /** The link's address at the selection, or null. */
  link: string | null;
  /** The selection holds text a thread can be started on. */
  commentable: boolean;
};

const storedOrNull = (value: unknown): StoredColor | null =>
  typeof value === 'string' ? toStoredColor(value) : null;

function blockStyle(lines: Editor['state']): BlockStyle {
  if (isActive(lines, 'codeBlock')) return 'other';
  for (const level of [1, 2, 3] as const) {
    if (isActive(lines, 'heading', { level })) return `heading${level}`;
  }
  return isActive(lines, 'paragraph') ? 'paragraph' : 'other';
}

export function readToolbarState(editor: Editor): ToolbarState {
  // Whole-line formats are read on the lines their tools change.
  const lines = withSelectedLines(editor.state);
  const highlighted = editor.isActive('highlight');
  const href: unknown = editor.getAttributes('link')['href'];
  return {
    block: blockStyle(lines),
    bold: editor.isActive('bold'),
    italic: editor.isActive('italic'),
    underline: editor.isActive('underline'),
    strike: editor.isActive('strike'),
    code: editor.isActive('code'),
    bulletList: isActive(lines, 'bulletList'),
    orderedList: isActive(lines, 'orderedList'),
    taskList: isActive(lines, 'taskList'),
    codeBlock: isActive(lines, 'codeBlock'),
    blockquote: isActive(lines, 'blockquote'),
    textColor: storedOrNull(editor.getAttributes('textStyle')['color']),
    highlight: highlighted
      ? (storedOrNull(editor.getAttributes('highlight')['color']) ?? 'preset:yellow')
      : null,
    link: editor.isActive('link') && typeof href === 'string' ? href : null,
    commentable: draftFromSelection(editor.state) !== null,
  };
}

/** The toolbar's state, re-rendering only when one of its values changes. */
export function useToolbarState(editor: Editor): ToolbarState {
  return useEditorState({ editor, selector: ({ editor: current }) => readToolbarState(current) });
}
