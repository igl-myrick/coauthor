// @vitest-environment jsdom
import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { CONTENT_FIELD, contentSchema } from './content-extensions';
import { decodeCopy, encodeCopy, looksTheSame } from './set-aside';
import { device } from './test/comment-devices';
import { EVERY_FEATURE_DOC } from './test-fixtures';

/** A doc with one paragraph, and its text. */
function paragraphDoc(value: string): { doc: Y.Doc; text: Y.XmlText } {
  const json = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }],
  };
  const doc = prosemirrorJSONToYDoc(contentSchema, json, CONTENT_FIELD);
  const paragraph = doc.getXmlFragment(CONTENT_FIELD).get(0) as Y.XmlElement;
  return { doc, text: paragraph.get(0) as Y.XmlText };
}

/** The same content and history in another doc. */
function sameDoc(doc: Y.Doc): Y.Doc {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  return other;
}

test('a copy decodes to the same content', () => {
  const doc = prosemirrorJSONToYDoc(contentSchema, EVERY_FEATURE_DOC, CONTENT_FIELD);
  expect(looksTheSame(decodeCopy(encodeCopy(doc)), doc)).toBe(true);
});

test('a copy carries no deleted text', () => {
  const { doc: made } = paragraphDoc('kept ');
  // Undo keeps deleted text from being collected; no collection at all is the worst case.
  const doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(made));
  const paragraph = doc.getXmlFragment(CONTENT_FIELD).get(0) as Y.XmlElement;
  const text = paragraph.get(0) as Y.XmlText;
  text.insert(5, 'secret');
  text.delete(5, 6);
  expect(new TextDecoder().decode(Y.encodeStateAsUpdate(doc))).toContain('secret');

  const copy = new TextDecoder().decode(encodeCopy(doc));
  expect(copy).toContain('kept');
  expect(copy).not.toContain('secret');
});

test('typed and undone looks the same', () => {
  const { doc, text } = paragraphDoc('one two');
  const before = sameDoc(doc);
  const undo = new Y.UndoManager(text);
  text.insert(3, ' more');
  expect(looksTheSame(doc, before)).toBe(false);
  undo.undo();
  expect(looksTheSame(doc, before)).toBe(true);
});

test('bold looks different', () => {
  const { doc, text } = paragraphDoc('one two');
  const before = sameDoc(doc);
  text.format(0, 3, { bold: {} });
  expect(looksTheSame(doc, before)).toBe(false);
});

test('the order that styles and attributes were set in makes no difference', () => {
  const styled = (marks: string[], attributes: [string, string][]) => {
    const { doc, text } = paragraphDoc('one two');
    for (const mark of marks) text.format(0, 3, { [mark]: {} });
    for (const [name, value] of attributes) {
      (text.parent as Y.XmlElement).setAttribute(name, value);
    }
    return doc;
  };
  const a = styled(
    ['bold', 'italic'],
    [
      ['dir', 'rtl'],
      ['textAlign', 'left'],
    ],
  );
  const b = styled(
    ['italic', 'bold'],
    [
      ['textAlign', 'left'],
      ['dir', 'rtl'],
    ],
  );
  expect(looksTheSame(a, b)).toBe(true);
});

/** A doc with these blocks, all empty. */
function emptyBlocks(...names: string[]): Y.Doc {
  const doc = new Y.Doc();
  doc.getXmlFragment(CONTENT_FIELD).push(names.map((name) => new Y.XmlElement(name)));
  return doc;
}

test('typed and removed in an empty document looks the same', () => {
  const on = device();
  const { content, editor } = on;
  const empty = new Y.Doc();
  editor.commands.insertContent('one');
  expect(looksTheSame(content, empty)).toBe(false);
  editor.commands.undo();
  expect(looksTheSame(content, empty)).toBe(true);

  // Deleting leaves the paragraph behind, where undo took it away.
  editor.commands.insertContent('one');
  editor.commands.deleteRange(on.find('one'));
  expect(content.getXmlFragment(CONTENT_FIELD)).toHaveLength(1);
  expect(looksTheSame(content, empty)).toBe(true);
  expect(looksTheSame(empty, content)).toBe(true);
  on.destroy();
});

test('only one plain empty paragraph looks like an empty document', () => {
  const empty = new Y.Doc();
  expect(looksTheSame(emptyBlocks('paragraph'), empty)).toBe(true);
  expect(looksTheSame(emptyBlocks('heading'), empty)).toBe(false);
  expect(looksTheSame(emptyBlocks('paragraph', 'paragraph'), empty)).toBe(false);
  const aligned = emptyBlocks('paragraph');
  (aligned.getXmlFragment(CONTENT_FIELD).get(0) as Y.XmlElement).setAttribute('textAlign', 'right');
  expect(looksTheSame(aligned, empty)).toBe(false);
});

test('a copy of a paragraph whose text was deleted looks the same', () => {
  const { doc, text } = paragraphDoc('one');
  doc.getXmlFragment(CONTENT_FIELD).push([new Y.XmlElement('paragraph')]);
  text.delete(0, 3);
  expect(looksTheSame(decodeCopy(encodeCopy(doc)), doc)).toBe(true);
});

test("content from a newer app can't be copied", () => {
  const { doc } = paragraphDoc('one');
  doc.getXmlFragment(CONTENT_FIELD).push([new Y.XmlElement('futureBlock')]);
  expect(() => encodeCopy(doc)).toThrow('futureBlock');

  const marked = paragraphDoc('one');
  marked.text.format(0, 3, { futureMark: {} });
  expect(() => encodeCopy(marked.doc)).toThrow('futureMark');
});
