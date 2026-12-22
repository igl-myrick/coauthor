// @vitest-environment jsdom
import { Editor, type JSONContent } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { CONTENT_FIELD, editorExtensions } from './index';

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

const text = (value: string) => ({ type: 'text', text: value });
const para = (value: string) => ({ type: 'paragraph', content: [text(value)] });

function setUp(content: JSONContent[]) {
  const doc = new Y.Doc();
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(doc),
  });
  editors.push(editor);
  editor.commands.setContent({ type: 'doc', content });
  return { doc, editor, page: editor.view.dom };
}

test('list items and quotes carry dir auto; other blocks take it from CSS', () => {
  const { page } = setUp([
    para('One'),
    { type: 'heading', attrs: { level: 2 }, content: [text('Two')] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('Three')] }] },
    {
      type: 'taskList',
      content: [{ type: 'taskItem', attrs: { checked: false }, content: [para('Four')] }],
    },
    { type: 'blockquote', content: [para('Five')] },
    { type: 'codeBlock', content: [text('six()')] },
  ]);
  const decorated = page.querySelectorAll('li, blockquote');
  expect(decorated.length).toBe(3);
  for (const block of decorated) expect(block.getAttribute('dir')).toBe('auto');
  for (const block of page.querySelectorAll('p, h2, pre')) {
    expect(block.hasAttribute('dir')).toBe(false);
  }
});

test('list items carry dir auto', () => {
  const { page } = setUp([
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('عنصر')] }] },
  ]);
  expect(page.querySelector('li')?.getAttribute('dir')).toBe('auto');
});

test('stores no direction', () => {
  const { doc, page } = setUp([
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('مرحبا')] }] },
  ]);
  expect(page.querySelector('li')?.getAttribute('dir')).toBe('auto');
  const stored = doc.getXmlFragment(CONTENT_FIELD).toJSON();
  expect(stored).toContain('مرحبا');
  expect(stored).not.toContain('dir');
});

test('list items made while editing carry dir auto', () => {
  const { editor, page } = setUp([
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('one')] }] },
    para('after'),
  ]);
  // Inside the item, after "one": position 1 (list) + 1 (item) + 1 (paragraph) + 3.
  editor.chain().setTextSelection(6).splitListItem('listItem').insertContent('two').run();
  const items = page.querySelectorAll('li');
  expect([...items].map((item) => item.textContent)).toEqual(['one', 'two']);
  for (const item of items) expect(item.getAttribute('dir')).toBe('auto');
});

test('a list item turned back into a paragraph loses dir auto', () => {
  const { editor, page } = setUp([
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('one')] }] },
  ]);
  editor.chain().setTextSelection(4).toggleBulletList().run();
  expect(page.querySelector('li')).toBeNull();
  const paragraph = page.querySelector('p');
  expect(paragraph?.textContent).toBe('one');
  expect(paragraph?.hasAttribute('dir')).toBe(false);
});
