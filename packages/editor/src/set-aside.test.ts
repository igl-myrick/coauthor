import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { CONTENT_FIELD, contentSchema } from './content-extensions';
import { decodeCopy, encodeCopy, looksTheSame } from './set-aside';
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

test("content from a newer app can't be copied", () => {
  const { doc } = paragraphDoc('one');
  doc.getXmlFragment(CONTENT_FIELD).push([new Y.XmlElement('futureBlock')]);
  expect(() => encodeCopy(doc)).toThrow('futureBlock');

  const marked = paragraphDoc('one');
  marked.text.format(0, 3, { futureMark: {} });
  expect(() => encodeCopy(marked.doc)).toThrow('futureMark');
});
