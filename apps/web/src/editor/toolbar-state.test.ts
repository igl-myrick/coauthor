import { contentExtensions } from '@coauthor/editor';
import { Editor, type JSONContent } from '@tiptap/react';
import { afterEach, expect, test } from 'vitest';
import { readToolbarState, type ToolbarState } from './toolbar-state';

let editor: Editor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

function editorWith(...content: JSONContent[]): Editor {
  editor = new Editor({ extensions: contentExtensions, content: { type: 'doc', content } });
  return editor;
}

const text = (value: string, marks?: JSONContent['marks']): JSONContent =>
  marks === undefined ? { type: 'text', text: value } : { type: 'text', text: value, marks };
/** The position just inside the text node holding `value`. */
function positionOf(ed: Editor, value: string): number {
  let found = -1;
  ed.state.doc.descendants((node, pos) => {
    if (found === -1 && node.isText && node.text === value) found = pos;
  });
  return found;
}

const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });

test('reads marks at the selection', () => {
  const ed = editorWith(paragraph(text('both', [{ type: 'bold' }, { type: 'italic' }])));
  ed.commands.setTextSelection({ from: 1, to: 5 });
  const state = readToolbarState(ed);
  expect(state.bold).toBe(true);
  expect(state.italic).toBe(true);
  expect(state.underline).toBe(false);
  expect(state.strike).toBe(false);
  expect(state.code).toBe(false);
  expect(state.link).toBeNull();
});

test('reads the block style', () => {
  const ed = editorWith(
    paragraph(text('plain')),
    { type: 'heading', attrs: { level: 2 }, content: [text('head')] },
    { type: 'codeBlock', content: [text('code')] },
  );
  ed.commands.setTextSelection(2);
  expect(readToolbarState(ed).block).toBe('paragraph');
  ed.commands.setTextSelection(9);
  expect(readToolbarState(ed).block).toBe('heading2');
  ed.commands.setTextSelection(15);
  const inCode = readToolbarState(ed);
  expect(inCode.block).toBe('other');
  expect(inCode.codeBlock).toBe(true);
});

test('reads list and block types', () => {
  const ed = editorWith(
    {
      type: 'taskList',
      content: [{ type: 'taskItem', attrs: { checked: false }, content: [paragraph(text('t'))] }],
    },
    { type: 'blockquote', content: [paragraph(text('q'))] },
  );
  ed.commands.setTextSelection(3);
  expect(readToolbarState(ed).taskList).toBe(true);
  expect(readToolbarState(ed).bulletList).toBe(false);
  ed.commands.setTextSelection(positionOf(ed, 'q'));
  expect(readToolbarState(ed).blockquote).toBe(true);
});

test('reads stored colors', () => {
  const ed = editorWith(
    paragraph(
      text('a', [{ type: 'textStyle', attrs: { color: 'preset:red' } }]),
      text('b', [{ type: 'textStyle', attrs: { color: '#123456' } }]),
      text('c', [{ type: 'textStyle', attrs: { color: 'preset:teal' } }]),
      text('d'),
    ),
  );
  ed.commands.setTextSelection({ from: 1, to: 2 });
  expect(readToolbarState(ed).textColor).toBe('preset:red');
  ed.commands.setTextSelection({ from: 2, to: 3 });
  expect(readToolbarState(ed).textColor).toBe('#123456');
  ed.commands.setTextSelection({ from: 3, to: 4 });
  expect(readToolbarState(ed).textColor).toBe('preset:teal');
  ed.commands.setTextSelection({ from: 4, to: 5 });
  expect(readToolbarState(ed).textColor).toBeNull();
});

test('a plain highlight reads as yellow', () => {
  const ed = editorWith(
    paragraph(
      text('a', [{ type: 'highlight' }]),
      text('b', [{ type: 'highlight', attrs: { color: 'preset:blue' } }]),
      text('c'),
    ),
  );
  ed.commands.setTextSelection({ from: 1, to: 2 });
  expect(readToolbarState(ed).highlight).toBe('preset:yellow');
  ed.commands.setTextSelection({ from: 2, to: 3 });
  expect(readToolbarState(ed).highlight).toBe('preset:blue');
  ed.commands.setTextSelection({ from: 3, to: 4 });
  expect(readToolbarState(ed).highlight).toBeNull();
});

test('reads the link', () => {
  const ed = editorWith(
    paragraph(text('go '), text('here', [{ type: 'link', attrs: { href: 'https://a.example' } }])),
  );
  ed.commands.setTextSelection(6);
  expect(readToolbarState(ed).link).toBe('https://a.example');
});

test.each<[string, JSONContent, (state: ToolbarState) => unknown]>([
  [
    'a list',
    { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph(text('two'))] }] },
    (state) => state.bulletList,
  ],
  ['a blockquote', { type: 'blockquote', content: [paragraph(text('two'))] }, (s) => s.blockquote],
  ['a code block', { type: 'codeBlock', content: [text('two')] }, (state) => state.codeBlock],
  [
    'a heading',
    { type: 'heading', attrs: { level: 1 }, content: [text('two')] },
    (state) => state.block === 'heading1',
  ],
])('a line the selection only touches does not hide that it is in %s', (_name, block, shown) => {
  // The tools leave such a line out, so what they show does too.
  const ed = editorWith(paragraph(text('one')), block, paragraph(text('four')));
  const from = positionOf(ed, 'two');
  const next = positionOf(ed, 'four');
  ed.commands.setTextSelection({ from, to: next });
  expect(shown(readToolbarState(ed))).toBe(true);
  ed.commands.setTextSelection({ from: positionOf(ed, 'one') + 3, to: from + 3 });
  expect(shown(readToolbarState(ed))).toBe(true);
  // One letter of the next line is selected: not all of it is in the block.
  ed.commands.setTextSelection({ from, to: next + 1 });
  expect(shown(readToolbarState(ed))).toBe(false);
});
