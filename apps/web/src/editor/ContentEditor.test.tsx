import { CONTENT_FIELD } from '@coauthor/editor';
import { threadPlacements } from '@coauthor/editor/comments';
import type { Editor } from '@tiptap/react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useCallback, useState } from 'react';
import { expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { device, type Device } from '@coauthor/editor/testing';
import { fakePresence } from '@coauthor/editor/testing';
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

/** Content an editor changes by itself: it links the address, or adds a paragraph at the end. */
const CHANGED_BY_ITSELF: [name: string, blocks: [type: string, text: string][]][] = [
  [
    'a web address',
    [
      ['paragraph', 'see example.com'],
      ['paragraph', 'More'],
    ],
  ],
  [
    'an email address',
    [
      ['paragraph', 'mail bob@acme.com'],
      ['paragraph', 'More'],
    ],
  ],
  [
    'a name like an address',
    [
      ['paragraph', 'see README.md'],
      ['paragraph', 'More'],
    ],
  ],
  [
    'a heading last',
    [
      ['paragraph', 'Text'],
      ['heading', 'Title'],
    ],
  ],
  [
    'a list last',
    [
      ['paragraph', 'Text'],
      ['bulletList', 'One'],
    ],
  ],
];

test.each(CHANGED_BY_ITSELF)(
  'writes nothing by itself when read-only: %s',
  async (_name, blocks) => {
    const doc = new Y.Doc();
    const last = blocks.at(-1)?.[1] ?? '';
    doc.getXmlFragment(CONTENT_FIELD).push(
      blocks.map(([type, text]) => {
        const block = new Y.XmlElement(type === 'bulletList' ? 'paragraph' : type);
        block.insert(0, [new Y.XmlText(text)]);
        if (type !== 'bulletList') return block;
        const [list, item] = [new Y.XmlElement(type), new Y.XmlElement('listItem')];
        item.insert(0, [block]);
        list.insert(0, [item]);
        return list;
      }),
    );
    const onUpdate = vi.fn();
    doc.on('update', onUpdate);
    const { textbox, getEditor } = renderEditor(doc, false);
    await waitFor(() => {
      expect(textbox().textContent).toContain(last);
    });
    // Whatever a plugin changed is written the next time the view updates.
    act(() => {
      getEditor().commands.setTextSelection(2);
    });
    expect(onUpdate).not.toHaveBeenCalled();
  },
);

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

// The toolbar goes only once the screen has heard of it, and its commands don't ask whether the
// editor is editable. What keeps the content is the binding, which stops writing: `ReadOnlyContent`
// refuses a command too, but alone it wouldn't stop the binding from deleting what it can't read.
test.each<[string, (editor: Editor) => boolean]>([
  ['bold', (editor) => editor.chain().selectAll().toggleBold().run()],
  ['a heading', (editor) => editor.chain().selectAll().toggleHeading({ level: 1 }).run()],
  ['inserting text', (editor) => editor.commands.insertContent('More')],
  ['clearing', (editor) => editor.commands.clearContent()],
])('%s changes nothing from the moment unknown content arrives', async (_, command) => {
  const doc = docWithParagraph('Hello');
  const { textbox, getEditor } = renderEditor(doc);
  await waitFor(() => {
    expect(textbox().textContent).toBe('Hello');
  });
  const content = () => doc.getXmlFragment(CONTENT_FIELD).toJSON();
  const updates = vi.fn();

  let arrived = '';
  act(() => {
    Y.applyUpdate(doc, unknownNodeUpdate(doc), 'remote');
    arrived = content();
    doc.on('update', updates);
    // Before React has rendered anything of it.
    command(getEditor());
  });
  expect(arrived).toContain('callout');
  expect(content()).toBe(arrived);

  // Nor once it has, or if something makes the editor editable again.
  act(() => {
    command(getEditor());
    getEditor().setEditable(true);
    command(getEditor());
  });
  expect(content()).toBe(arrived);
  expect(updates).not.toHaveBeenCalled();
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

// The document's screen keeps the report in its own state, which React won't have changed while the
// editor renders.
test('unknown content on load is reported once the editor has rendered', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const doc = docWithParagraph('Hello');
  Y.applyUpdate(doc, unknownNodeUpdate(doc));
  function Screen() {
    const [failed, setFailed] = useState(false);
    const report = useCallback(() => {
      setFailed(true);
    }, []);
    return (
      <>
        <p>{failed ? 'unreadable' : 'readable'}</p>
        <ContentEditor doc={doc} editable label={LABEL} onContentError={report} />
      </>
    );
  }

  render(<Screen />);

  // Read-only from the first moment, whenever the report comes.
  expect(screen.getByRole('textbox').getAttribute('contenteditable')).toBe('false');
  expect(await screen.findByText('unreadable')).toBeDefined();
  expect(screen.getByRole('textbox').getAttribute('contenteditable')).toBe('false');
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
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
  const props = (who: string, ownUserId = 'someone-else') => ({
    doc,
    ownUserId,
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
    setOwnUser: (id: string) => {
      view.rerender(<ContentEditor {...props(name, id)} />);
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

test("does not draw the carets of this user's other tabs", async () => {
  const doc = docWithParagraph('Hello');
  const { container, presence, setOwnUser } = renderWithPresence(doc, 'Ada');
  setOwnUser(ADA);
  act(() => {
    presence.put(caretState(doc));
  });
  // Drawn on a zero-delay timer after a presence change.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(container.querySelector('.presence-caret')).toBeNull();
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

test('places comment threads in the text, through edits by others', () => {
  const other: Device = device({ content: '<p>Hello brave new world</p>' });
  other.comment('brave new');
  const doc = new Y.Doc();
  const comments = new Y.Doc();
  const receive = () => {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other.content), 'remote');
  };
  receive();
  Y.applyUpdate(comments, Y.encodeStateAsUpdate(other.comments), 'remote');
  let editor: Editor | undefined;
  render(
    <ContentEditor
      doc={doc}
      comments={comments}
      editable={false}
      label={LABEL}
      onContentError={vi.fn()}
      onReady={(ready) => (editor = ready)}
    />,
  );
  const place = () => editor && threadPlacements(editor.state).get('thread');
  expect(place()).toEqual({ status: 'placed', ...other.find('brave new') });

  other.editor.chain().setTextSelection(other.find('brave').from).splitBlock().run();
  act(receive);
  expect(place()).toEqual({ status: 'placed', ...other.find('brave new') });
  other.destroy();
});
