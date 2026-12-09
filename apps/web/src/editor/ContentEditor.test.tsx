import { CONTENT_FIELD } from '@coauthor/editor';
import type { Editor } from '@tiptap/react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { ContentEditor } from './ContentEditor';

const LABEL = 'Notes';

function docWithParagraph(text: string): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(CONTENT_FIELD).insert(0, [paragraph]);
  return doc;
}

/** An update adding a node type this app's schema doesn't know, as a newer client writes. */
function unknownNodeUpdate(doc: Y.Doc): Uint8Array {
  const newer = new Y.Doc();
  Y.applyUpdate(newer, Y.encodeStateAsUpdate(doc));
  const callout = new Y.XmlElement('callout');
  newer.getXmlFragment(CONTENT_FIELD).insert(0, [callout]);
  return Y.encodeStateAsUpdate(newer, Y.encodeStateVector(doc));
}

function renderEditor(doc: Y.Doc, editable = true, onContentError = vi.fn()) {
  let editor: Editor | undefined;
  const view = render(
    <ContentEditor
      doc={doc}
      editable={editable}
      label={LABEL}
      onContentError={onContentError}
      onReady={(ready) => {
        editor = ready;
      }}
    />,
  );
  const textbox = () => screen.getByRole('textbox', { name: LABEL });
  const getEditor = () => {
    if (editor === undefined) throw new Error('editor not ready');
    return editor;
  };
  return { ...view, textbox, getEditor, onContentError };
}

test("renders the doc's content", async () => {
  const { textbox } = renderEditor(docWithParagraph('Hello'));
  await waitFor(() => {
    expect(textbox().textContent).toBe('Hello');
  });
});

test('typing writes to the doc', async () => {
  const doc = new Y.Doc();
  const { getEditor } = renderEditor(doc);
  await waitFor(() => {
    getEditor();
  });
  act(() => {
    getEditor().commands.insertContent('Hi');
  });
  expect(doc.getXmlFragment(CONTENT_FIELD).toJSON()).toContain('Hi');
});

test('read-only when not editable, and follows the prop', async () => {
  const doc = new Y.Doc();
  const { textbox, rerender, onContentError } = renderEditor(doc, true);
  await waitFor(() => {
    expect(textbox().getAttribute('contenteditable')).toBe('true');
  });
  const before = textbox();

  rerender(
    <ContentEditor doc={doc} editable={false} label={LABEL} onContentError={onContentError} />,
  );
  await waitFor(() => {
    expect(textbox().getAttribute('contenteditable')).toBe('false');
  });
  expect(textbox()).toBe(before);
});

test('content it cannot parse locks the editor and keeps the doc', async () => {
  const doc = docWithParagraph('Hello');
  const { textbox, onContentError } = renderEditor(doc);
  await waitFor(() => {
    expect(textbox().textContent).toBe('Hello');
  });

  act(() => {
    Y.applyUpdate(doc, unknownNodeUpdate(doc), 'remote');
  });

  await waitFor(() => {
    expect(onContentError).toHaveBeenCalledTimes(1);
  });
  expect(textbox().getAttribute('contenteditable')).toBe('false');
  expect(doc.isDestroyed).toBe(false);
  expect(doc.getXmlFragment(CONTENT_FIELD).toJSON()).toContain('callout');
  expect(doc.getXmlFragment(CONTENT_FIELD).toJSON()).toContain('Hello');
});

test('unknown content on load also locks and stays locked', async () => {
  const doc = docWithParagraph('Hello');
  Y.applyUpdate(doc, unknownNodeUpdate(doc));
  const { textbox, rerender, onContentError } = renderEditor(doc);

  await waitFor(() => {
    expect(onContentError).toHaveBeenCalled();
  });
  expect(textbox().getAttribute('contenteditable')).toBe('false');
  expect(doc.getXmlFragment(CONTENT_FIELD).toJSON()).toContain('callout');

  rerender(<ContentEditor doc={doc} editable label={LABEL} onContentError={onContentError} />);
  expect(textbox().getAttribute('contenteditable')).toBe('false');
});

test('the undo shortcut is the Yjs one', async () => {
  const doc = new Y.Doc();
  const { getEditor, textbox } = renderEditor(doc);
  await waitFor(() => {
    getEditor();
  });
  act(() => {
    getEditor().commands.insertContent('Typed');
  });
  expect(textbox().textContent).toBe('Typed');

  fireEvent.keyDown(textbox(), { key: 'z', ctrlKey: true });

  await waitFor(() => {
    expect(textbox().textContent).toBe('');
  });
  expect(doc.getXmlFragment(CONTENT_FIELD).toJSON()).not.toContain('Typed');
});

test('right-to-left and mixed text, and markup-like text, round-trip unchanged', async () => {
  const doc = new Y.Doc();
  const { getEditor, textbox } = renderEditor(doc);
  await waitFor(() => {
    getEditor();
  });
  const text = 'تقرير Q4 ‮abc <script>alert(1)</script>';
  act(() => {
    getEditor().commands.insertContent({ type: 'paragraph', content: [{ type: 'text', text }] });
  });
  expect(textbox().textContent).toBe(text);
  expect(textbox().querySelector('script')).toBeNull();
  expect(getEditor().getText()).toBe(text);
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  const stored = copy.getXmlFragment(CONTENT_FIELD).toDOM().textContent;
  expect(stored).toBe(text);
});
