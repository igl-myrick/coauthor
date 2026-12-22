import { CONTENT_FIELD } from '@coauthor/editor';
import type { Editor, JSONContent } from '@tiptap/react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { ContentEditor } from './ContentEditor';

const text = (value: string) => ({ type: 'text', text: value });
const para = (value: string) => ({ type: 'paragraph', content: [text(value)] });

async function renderContent(content: JSONContent[]) {
  const doc = new Y.Doc();
  let editor: Editor | undefined;
  render(
    <ContentEditor
      doc={doc}
      editable
      label="Notes"
      onContentError={vi.fn()}
      onReady={(ready) => {
        editor = ready;
      }}
    />,
  );
  await waitFor(() => {
    expect(editor).toBeDefined();
  });
  act(() => {
    editor?.commands.setContent({ type: 'doc', content });
  });
  return { doc, editor, textbox: screen.getByRole('textbox', { name: 'Notes' }) };
}

test('list items and quotes carry dir auto; other blocks take it from CSS', async () => {
  const { textbox } = await renderContent([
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
  const decorated = textbox.querySelectorAll('li, blockquote');
  expect(decorated.length).toBe(3);
  for (const block of decorated) expect(block.getAttribute('dir')).toBe('auto');
  for (const block of textbox.querySelectorAll('p, h2, pre')) {
    expect(block.hasAttribute('dir')).toBe(false);
  }
});

test('list items carry dir auto', async () => {
  const { textbox } = await renderContent([
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('عنصر')] }] },
  ]);
  expect(textbox.querySelector('li')?.getAttribute('dir')).toBe('auto');
});

test('stores no direction', async () => {
  const { doc, textbox } = await renderContent([
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('مرحبا')] }] },
  ]);
  expect(textbox.querySelector('li')?.getAttribute('dir')).toBe('auto');
  const stored = doc.getXmlFragment(CONTENT_FIELD).toJSON();
  expect(stored).toContain('مرحبا');
  expect(stored).not.toContain('dir');
});

test('list items made while editing carry dir auto', async () => {
  const { editor, textbox } = await renderContent([
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('one')] }] },
    para('after'),
  ]);
  act(() => {
    // Inside the item, after "one": position 1 (list) + 1 (item) + 1 (paragraph) + 3.
    editor?.chain().setTextSelection(6).splitListItem('listItem').insertContent('two').run();
  });
  const items = textbox.querySelectorAll('li');
  expect([...items].map((item) => item.textContent)).toEqual(['one', 'two']);
  for (const item of items) expect(item.getAttribute('dir')).toBe('auto');
});

test('a list item turned back into a paragraph loses dir auto', async () => {
  const { editor, textbox } = await renderContent([
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('one')] }] },
  ]);
  act(() => {
    editor?.chain().setTextSelection(4).toggleBulletList().run();
  });
  expect(textbox.querySelector('li')).toBeNull();
  const paragraph = textbox.querySelector('p');
  expect(paragraph?.textContent).toBe('one');
  expect(paragraph?.hasAttribute('dir')).toBe(false);
});
