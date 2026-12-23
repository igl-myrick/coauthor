// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { afterEach, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { editorExtensions } from './editor-extensions';

let editor: Editor;
afterEach(() => {
  editor.destroy();
});

const LINES = '<p>one</p><p>two</p><p>three</p><p>four</p>';

/** Selects from `anchor` to `head`, each a line's text and an offset in it. */
function setup(html: string, anchor: [string, number], head: [string, number]) {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(new Y.Doc()),
  });
  editor.commands.setContent(html);
  const at = ([text, offset]: [string, number]) => {
    let found = -1;
    editor.state.doc.descendants((node, pos) => {
      if (found === -1 && node.isTextblock && node.textContent === text) found = pos + 1 + offset;
    });
    if (found === -1) throw new Error(`no line "${text}"`);
    return found;
  };
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at(anchor), at(head))),
  );
}

/** Each line, with the blocks it is in. */
function lines(): string[] {
  const found: string[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return;
    const $pos = editor.state.doc.resolve(pos + 1);
    const names: string[] = [];
    for (let depth = 1; depth <= $pos.depth; depth += 1) names.push($pos.node(depth).type.name);
    found.push(`${node.textContent}: ${names.join(' ')}`);
  });
  return found;
}
/** The lines a tool changed. */
const changed = () =>
  lines()
    .filter((line) => !line.endsWith(': paragraph'))
    .map((line) => line.split(':')[0]);

describe.each<[string, () => boolean]>([
  ['bulleted list', () => editor.commands.toggleBulletList()],
  ['numbered list', () => editor.commands.toggleOrderedList()],
  ['checklist', () => editor.commands.toggleTaskList()],
  ['heading', () => editor.commands.setHeading({ level: 1 })],
  ['heading by keyboard', () => editor.commands.toggleHeading({ level: 1 })],
  ['blockquote', () => editor.commands.toggleBlockquote()],
  ['code block', () => editor.commands.toggleCodeBlock()],
])('%s', (_name, apply) => {
  test.each<[string, [string, number], [string, number]]>([
    ['ending at the start of the next line', ['two', 0], ['four', 0]],
    ['the same, selected upwards', ['four', 0], ['two', 0]],
    ['starting at the end of the line above', ['one', 3], ['three', 5]],
    ['the same, selected upwards', ['three', 5], ['one', 3]],
    ['both', ['one', 3], ['four', 0]],
  ])('leaves out a line it only touches: %s', (_case, anchor, head) => {
    setup(LINES, anchor, head);
    apply();
    expect(changed()).toEqual(['two', 'three']);
  });

  test('a line with one letter selected counts', () => {
    setup(LINES, ['one', 2], ['three', 1]);
    apply();
    expect(changed()).toEqual(['one', 'two', 'three']);
  });

  test('a caret changes its own line, at either end of it', () => {
    setup(LINES, ['two', 0], ['two', 0]);
    apply();
    expect(changed()).toEqual(['two']);
    editor.destroy();
    setup(LINES, ['two', 3], ['two', 3]);
    apply();
    expect(changed()).toEqual(['two']);
  });
});

test('an empty line the selection starts on counts; one it ends on does not', () => {
  setup('<p></p><p>two</p><p>three</p>', ['', 0], ['three', 0]);
  editor.commands.toggleBulletList();
  expect(changed()).toEqual(['', 'two']);
});

test('the selection stays on the same text, the same way round', () => {
  setup(LINES, ['four', 0], ['two', 0]);
  editor.commands.toggleBulletList();
  const { anchor, head, from, to } = editor.state.selection;
  expect(anchor).toBeGreaterThan(head);
  expect(editor.state.doc.textBetween(from, to, '|')).toMatch(/^two\|+three$/);
});

test('using the tool again takes the same lines out of the list', () => {
  setup(LINES, ['two', 0], ['four', 0]);
  editor.commands.toggleBulletList();
  editor.commands.toggleBulletList();
  expect(changed()).toEqual([]);
});

test('indenting leaves out an item it only touches', () => {
  setup(
    '<ul><li><p>one</p></li><li><p>two</p></li><li><p>three</p></li></ul><p>end</p>',
    ['two', 0],
    ['three', 0],
  );
  editor.commands.sinkListItem('listItem');
  expect(lines()).toEqual([
    'one: bulletList listItem paragraph',
    'two: bulletList listItem bulletList listItem paragraph',
    'three: bulletList listItem paragraph',
    'end: paragraph',
  ]);
});
