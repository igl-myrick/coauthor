import type { Node as PmNode } from '@tiptap/pm/model';
import { prosemirrorJSONToYDoc, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CONTENT_FIELD, contentSchema } from './content-extensions';
import { EVERY_FEATURE_DOC } from './test-fixtures';

/** The ProseMirror document a Y.Doc holds, checked against the schema. */
function pm(doc: Y.Doc): PmNode {
  const node = contentSchema.nodeFromJSON(
    yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(CONTENT_FIELD)),
  );
  node.check();
  return node;
}

/** A Y.Doc holding `json`, and a second replica that starts from the same state. */
function twoReplicas(json: unknown): [Y.Doc, Y.Doc] {
  const a = prosemirrorJSONToYDoc(contentSchema, json, CONTENT_FIELD);
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  return [a, b];
}

/** Applies the given updates to a fresh replica, in order, and returns its document. */
function replay(base: Uint8Array, ...updates: Uint8Array[]): PmNode {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, base);
  updates.forEach((u) => Y.applyUpdate(doc, u));
  return pm(doc);
}

/** Every color-bearing mark in the document, as `markName:color`. */
function markColors(doc: PmNode): Set<string> {
  const found = new Set<string>();
  doc.descendants((node) => {
    node.marks
      .filter((m) => m.type.name === 'textStyle' || m.type.name === 'highlight')
      .forEach((m) => found.add(`${m.type.name}:${String(m.attrs.color)}`));
  });
  return found;
}

const firstParagraphText = (doc: Y.Doc): Y.XmlText => {
  const paragraph = doc.getXmlFragment(CONTENT_FIELD).get(0) as Y.XmlElement;
  return paragraph.get(0) as Y.XmlText;
};

const START = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello world' }] }],
};

describe('Yjs encoding', () => {
  it('round-trips every node, mark and color value unchanged', () => {
    const doc = pm(prosemirrorJSONToYDoc(contentSchema, EVERY_FEATURE_DOC, CONTENT_FIELD));
    expect(doc.toJSON()).toEqual(contentSchema.nodeFromJSON(EVERY_FEATURE_DOC).toJSON());
    // Both sides above pass through the schema, which would drop an undeclared attribute from
    // each alike, so check the stored color values themselves too.
    expect(markColors(doc)).toEqual(
      new Set([
        'textStyle:preset:red',
        'textStyle:#123456',
        'textStyle:preset:teal',
        'highlight:null',
        'highlight:preset:yellow',
      ]),
    );
  });
});

describe('concurrent edits', () => {
  it('converge for marks and text in either order', () => {
    const [a, b] = twoReplicas(START);
    const base = Y.encodeStateAsUpdate(a);

    firstParagraphText(a).format(0, 5, { textStyle: { color: 'preset:red' } }); // "hello"
    firstParagraphText(b).insert(2, 'XY'); // inside "hello"
    firstParagraphText(b).format(4, 6, { highlight: { color: '#ffff00' } });
    const updateA = Y.encodeStateAsUpdate(a);
    const updateB = Y.encodeStateAsUpdate(b);

    const ab = replay(base, updateA, updateB);
    const ba = replay(base, updateB, updateA);
    expect(ab.toJSON()).toEqual(ba.toJSON());
    expect(ab.textContent).toBe('heXYllo world');

    expect(markColors(ab)).toEqual(new Set(['textStyle:preset:red', 'highlight:#ffff00']));
  });

  it('converge for block edits in either order', () => {
    const [a, b] = twoReplicas(START);
    const base = Y.encodeStateAsUpdate(a);

    // A wraps the first paragraph in a bullet list.
    const fragmentA = a.getXmlFragment(CONTENT_FIELD);
    a.transact(() => {
      const list = new Y.XmlElement('bulletList');
      const item = new Y.XmlElement('listItem');
      const paragraph = new Y.XmlElement('paragraph');
      paragraph.insert(0, [new Y.XmlText('hello world')]);
      item.insert(0, [paragraph]);
      list.insert(0, [item]);
      fragmentA.delete(0, 1);
      fragmentA.insert(0, [list]);
    });
    // B appends a paragraph after it.
    const added = new Y.XmlElement('paragraph');
    added.insert(0, [new Y.XmlText('appended')]);
    b.getXmlFragment(CONTENT_FIELD).push([added]);

    const updateA = Y.encodeStateAsUpdate(a);
    const updateB = Y.encodeStateAsUpdate(b);
    const ab = replay(base, updateA, updateB);
    const ba = replay(base, updateB, updateA);

    expect(ab.toJSON()).toEqual(ba.toJSON());
    expect(ab.child(0).type.name).toBe('bulletList');
    expect(ab.lastChild?.textContent).toBe('appended');
  });
});
