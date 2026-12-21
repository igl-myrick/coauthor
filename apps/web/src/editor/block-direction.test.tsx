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
  return { doc, textbox: screen.getByRole('textbox', { name: 'Notes' }) };
}

test('every block carries dir auto', async () => {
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
  const blocks = textbox.querySelectorAll('p, h2, li, blockquote, pre');
  expect(blocks.length).toBeGreaterThanOrEqual(9);
  for (const block of blocks) expect(block.getAttribute('dir')).toBe('auto');
});

test('list items carry dir auto', async () => {
  const { textbox } = await renderContent([
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('عنصر')] }] },
  ]);
  expect(textbox.querySelector('li')?.getAttribute('dir')).toBe('auto');
});

test('stores no direction', async () => {
  const { doc, textbox } = await renderContent([para('مرحبا'), para('Hello')]);
  expect(textbox.querySelector('p')?.getAttribute('dir')).toBe('auto');
  const stored = doc.getXmlFragment(CONTENT_FIELD).toJSON();
  expect(stored).toContain('مرحبا');
  expect(stored).not.toContain('dir');
});
