import { CONTENT_FIELD } from '@coauthor/editor';
import type { Editor } from '@tiptap/react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { device, type Device } from '../test/comment-devices';
import { fakePresence } from '../test/fake-presence';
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

test('a read-only editor can take focus and says it is read-only', async () => {
  const doc = docWithParagraph('Hello');
  const { textbox, rerender, onContentError } = renderEditor(doc, false);
  await waitFor(() => {
    expect(textbox().getAttribute('aria-readonly')).toBe('true');
  });
  expect(textbox().getAttribute('tabindex')).toBe('0');
  expect(textbox().getAttribute('contenteditable')).toBe('false');
  textbox().focus();
  expect(document.activeElement).toBe(textbox());

  rerender(<ContentEditor doc={doc} editable label={LABEL} onContentError={onContentError} />);
  await waitFor(() => {
    expect(textbox().getAttribute('contenteditable')).toBe('true');
  });
  expect(textbox().hasAttribute('aria-readonly')).toBe(false);
  expect(textbox().getAttribute('tabindex')).toBe('0');
  expect(document.activeElement).toBe(textbox());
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

// Presence (presence design, 4.1b): other people's carets, from the lease's presence handle.

const ADA = '0190a000-0000-7000-8000-00000000000a';

/** A caret for ADA after the first character of the first paragraph. */
function caretState(doc: Y.Doc): Map<number, Record<string, unknown>> {
  const paragraph = doc.getXmlFragment(CONTENT_FIELD).get(0) as Y.XmlElement;
  const text = paragraph.get(0) as Y.XmlText;
  const position: unknown = Y.relativePositionToJSON(
    Y.createRelativePositionFromTypeIndex(text, 1),
  );
  return new Map([[7, { user: { id: ADA }, cursor: { anchor: position, head: position } }]]);
}

function renderWithPresence(doc: Y.Doc, name: string) {
  const presence = fakePresence();
  const editors: Editor[] = [];
  const props = (who: string) => ({
    doc,
    editable: true,
    label: LABEL,
    onContentError: vi.fn(),
    onReady: (ready: Editor) => editors.push(ready),
    presence,
    describe: () => ({ name: who, color: 'blue' as const }),
  });
  const view = render(<ContentEditor {...props(name)} />);
  return {
    ...view,
    presence,
    editors,
    rename: (who: string) => {
      view.rerender(<ContentEditor {...props(who)} />);
    },
  };
}

const label = (container: HTMLElement) => container.querySelector('.presence-label')?.textContent;

test("draws other people's carets from the presence handle", async () => {
  const doc = docWithParagraph('Hello');
  const { container, presence } = renderWithPresence(doc, 'Ada');
  act(() => {
    presence.put(caretState(doc));
  });
  await waitFor(() => {
    expect(label(container)).toBe('Ada');
  });
});

test('redraws when the people map changes', async () => {
  const doc = docWithParagraph('Hello');
  const { container, presence, rename } = renderWithPresence(doc, 'Unknown user');
  act(() => {
    presence.put(caretState(doc));
  });
  await waitFor(() => {
    expect(label(container)).toBe('Unknown user');
  });
  rename('Ada');
  await waitFor(() => {
    expect(label(container)).toBe('Ada');
  });
});

test('the editor is not recreated when presence or people change', async () => {
  const doc = docWithParagraph('Hello');
  const { container, presence, rename, editors } = renderWithPresence(doc, 'Ada');
  await waitFor(() => {
    expect(editors.length).toBeGreaterThan(0);
  });
  const first = editors[0];
  act(() => {
    presence.put(caretState(doc));
  });
  rename('Ada Lovelace');
  await waitFor(() => {
    expect(label(container)).toBe('Ada Lovelace');
  });
  expect(new Set(editors)).toEqual(new Set([first]));
});

/** What another device has, with a thread on "brave new", and this one's copies of it. */
function commented() {
  const other: Device = device({ content: '<p>Hello brave new world</p>', mayRepair: () => false });
  other.comment('brave new');
  const doc = new Y.Doc();
  const comments = new Y.Doc();
  const receive = () => {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other.content), 'remote');
  };
  receive();
  Y.applyUpdate(comments, Y.encodeStateAsUpdate(other.comments), 'remote');
  const breakAnchor = () => {
    const { from } = other.find('brave');
    other.editor.chain().setTextSelection(from).splitBlock().run();
  };
  let repairs = 0;
  comments.on('update', () => (repairs += 1));
  return { doc, comments, receive, breakAnchor, repairs: () => repairs };
}

test('keeps comment threads on their text, only while that is allowed', () => {
  const { doc, comments, receive, breakAnchor, repairs } = commented();
  const editor = (mayRepairComments: boolean) => (
    <ContentEditor
      doc={doc}
      comments={comments}
      mayRepairComments={mayRepairComments}
      editable={false}
      label={LABEL}
      onContentError={vi.fn()}
    />
  );
  const { rerender } = render(editor(true));
  const textbox = screen.getByRole('textbox', { name: LABEL });
  breakAnchor();
  act(receive);
  expect(repairs()).toBe(1);

  rerender(editor(false));
  // The same editor, so nobody loses their place.
  expect(screen.getByRole('textbox', { name: LABEL })).toBe(textbox);
  breakAnchor();
  act(receive);
  expect(repairs()).toBe(1);
});

test('repairs nothing once content could not be parsed, even when it can be again', async () => {
  const { doc, comments, receive, breakAnchor, repairs } = commented();
  const onContentError = vi.fn();
  render(
    <ContentEditor
      doc={doc}
      comments={comments}
      mayRepairComments
      editable
      label={LABEL}
      onContentError={onContentError}
    />,
  );
  act(() => {
    Y.applyUpdate(doc, unknownNodeUpdate(doc), 'remote');
  });
  await waitFor(() => {
    expect(onContentError).toHaveBeenCalled();
  });
  // The newer app takes its block out again, and this editor follows changes once more.
  act(() => {
    doc.transact(() => {
      doc.getXmlFragment(CONTENT_FIELD).delete(0);
    }, 'remote');
  });
  breakAnchor();
  act(receive);
  expect(screen.getByRole('textbox', { name: LABEL }).querySelectorAll('p')).toHaveLength(2);
  expect(repairs()).toBe(0);
});
