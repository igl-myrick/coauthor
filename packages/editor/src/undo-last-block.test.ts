// @vitest-environment jsdom
// Undoing the first thing written in a document must not leave it without a block: the Yjs binding
// takes that for content it can't show, and stops editing.
import { CONTENT_FIELD, editorExtensions } from './index';
import { Editor } from '@tiptap/core';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import { afterEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function open(doc: Y.Doc, editable = true) {
  const onContentError = vi.fn();
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(doc),
    editable,
    enableContentCheck: true,
    onContentError,
  });
  cleanups.push(() => {
    editor.destroy();
    doc.destroy();
  });
  return { doc, editor, onContentError };
}

/** Someone writing in a new document, and someone else who has it open to read. */
function openBoth() {
  const writer = open(new Y.Doc());
  const reader = open(new Y.Doc(), false);
  writer.doc.on('update', (update: Uint8Array) => {
    Y.applyUpdate(reader.doc, update, 'remote');
  });
  return { writer, reader };
}

const stored = ({ doc }: { doc: Y.Doc }) => doc.getXmlFragment(CONTENT_FIELD).toJSON();
const newUndoStep = ({ editor }: { editor: Editor }) => {
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();
};

const FIRST_WRITTEN: [name: string, write: (editor: Editor) => void][] = [
  ['text', (editor) => editor.commands.insertContent('Hello')],
  [
    'a heading',
    (editor) => editor.chain().toggleHeading({ level: 1 }).insertContent('Hello').run(),
  ],
  ['a list', (editor) => editor.chain().toggleBulletList().insertContent('Hello').run()],
  [
    'two paragraphs',
    (editor) => editor.chain().insertContent('Hello').splitBlock().insertContent('there').run(),
  ],
];

test.each(FIRST_WRITTEN)(
  'undoing %s, the first thing written, leaves an empty paragraph',
  (_, write) => {
    const { writer, reader } = openBoth();
    write(writer.editor);
    expect(reader.editor.getText()).toContain('Hello');

    writer.editor.commands.undo();
    for (const each of [writer, reader]) {
      expect(stored(each)).toBe('<paragraph></paragraph>');
      expect(each.editor.getHTML()).toBe('<p></p>');
      expect(each.onContentError).not.toHaveBeenCalled();
    }

    writer.editor.commands.insertContent('Again');
    expect(stored(reader)).toBe('<paragraph>Again</paragraph>');
    expect(reader.editor.getText()).toBe('Again');
  },
);

test.each(FIRST_WRITTEN)('redo brings %s back, and nothing else', (_, write) => {
  const { writer, reader } = openBoth();
  write(writer.editor);
  const written = stored(writer);

  for (let times = 0; times < 2; times += 1) {
    writer.editor.commands.undo();
    expect(stored(writer)).toBe('<paragraph></paragraph>');
    writer.editor.commands.redo();
    expect(stored(writer)).toBe(written);
    expect(stored(reader)).toBe(written);
  }
});

test('with another block left, undo adds nothing', () => {
  const { writer } = openBoth();
  writer.editor.commands.insertContent('One');
  newUndoStep(writer);
  writer.editor.chain().splitBlock().insertContent('Two').run();
  writer.editor.commands.undo();
  expect(stored(writer)).toBe('<paragraph>One</paragraph>');
});

test("undo keeps someone else's block, and adds none beside it", () => {
  const { writer } = openBoth();
  writer.editor.commands.insertContent('Mine');
  const theirs = new Y.Doc();
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(writer.doc));
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText('Theirs')]);
  theirs.getXmlFragment(CONTENT_FIELD).push([paragraph]);
  Y.applyUpdate(writer.doc, Y.encodeStateAsUpdate(theirs), 'remote');
  theirs.destroy();

  writer.editor.commands.undo();
  expect(stored(writer)).toBe('<paragraph>Theirs</paragraph>');
});
