// @vitest-environment jsdom
// Links and the paragraph at the end are added by plugins, not by the person, and a server refuses
// everything a viewer's device writes (refused edits design, §1).
import { CONTENT_FIELD, contentSchema, editorExtensions } from './index';
import { Editor, type JSONContent } from '@tiptap/core';
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { afterEach, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { device, EVERY_KIND, newUndoStep, send } from './test';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const paragraph = (text: string): JSONContent => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});
const document = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });
const heading: JSONContent = {
  type: 'heading',
  attrs: { level: 1 },
  content: [{ type: 'text', text: 'Title' }],
};
const list: JSONContent = {
  type: 'bulletList',
  content: [{ type: 'listItem', content: [paragraph('One')] }],
};

/** Content an editor would change by itself. */
const CASES: [name: string, content: JSONContent][] = [
  ['a web address', document(paragraph('see example.com'), paragraph('More'))],
  ['an email address', document(paragraph('mail bob@acme.com'), paragraph('More'))],
  ['a name like an address', document(paragraph('see README.md'), paragraph('More'))],
  ['a heading last', document(paragraph('Text'), heading)],
  ['a list last', document(paragraph('Text'), list)],
  ['every kind of block, and a list last', document(...(EVERY_KIND.content ?? []), list)],
];

/** Puts the content in as someone else's, without an editor that would change it. */
function receive(doc: Y.Doc, content: JSONContent): void {
  const theirs = new Y.Doc();
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
  const fragment = theirs.getXmlFragment(CONTENT_FIELD);
  theirs.transact(() => {
    fragment.delete(0, fragment.length);
    prosemirrorJSONToYXmlFragment(contentSchema, content, fragment);
  });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(doc)), 'remote');
  theirs.destroy();
}

/** An editor that starts read-only, as the app's does, and the changes this device makes. */
function open(content?: JSONContent) {
  const doc = new Y.Doc();
  if (content !== undefined) receive(doc, content);
  const written = { times: 0 };
  doc.on('update', (_update: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') written.times += 1;
  });
  const editor = new Editor({
    element: globalThis.document.createElement('div'),
    extensions: editorExtensions(doc),
    editable: false,
    enableContentCheck: true,
  });
  cleanups.push(() => {
    editor.destroy();
    doc.destroy();
  });
  return { doc, editor, written };
}

/** The editor shows what the doc holds. */
function expectInStep({ doc, editor }: ReturnType<typeof open>): void {
  const stored = yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(CONTENT_FIELD)) as JSONContent;
  expect(editor.state.doc.toJSON()).toEqual(contentSchema.nodeFromJSON(stored).toJSON());
}

describe('a read-only editor writes nothing', () => {
  test.each(CASES)('when it opens: %s', (_name, content) => {
    const on = open(content);
    on.editor.setEditable(false);
    on.editor.commands.setTextSelection(2);
    expect(on.written.times).toBe(0);
    expectInStep(on);
  });

  test.each(CASES)('when it arrives: %s', (_name, content) => {
    const on = open(document(paragraph('Before')));
    receive(on.doc, content);
    on.editor.commands.setTextSelection(2);
    receive(on.doc, content);
    on.editor.setEditable(false);
    expect(on.written.times).toBe(0);
    expectInStep(on);
  });

  test('when a command would change it', () => {
    const on = open(document(paragraph('Text')));
    on.editor.commands.insertContentAt(1, 'More ');
    expect(on.written.times).toBe(0);
    expectInStep(on);
  });

  test("while someone else's edits arrive one by one", () => {
    const ana = device({ content: document(paragraph('First'), paragraph('Second')) });
    const ben = device();
    cleanups.push(() => {
      ana.destroy();
      ben.destroy();
    });
    ben.editor.setEditable(false);
    let written = 0;
    ben.content.on('update', (_update: Uint8Array, origin: unknown) => {
      if (origin !== 'remote') written += 1;
    });
    const edits: (() => unknown)[] = [
      () => ana.editor.commands.insertContentAt(ana.find('First').to, ' at example.com'),
      () => ana.comment('Second'),
      () => ana.editor.chain().setTextSelection(ana.find('cond').from).splitBlock().run(),
      () => {
        newUndoStep(ana);
        return ana.editor.commands.toggleBulletList();
      },
      () => ana.editor.commands.undo(),
      () => ana.editor.commands.redo(),
    ];
    for (const edit of edits) {
      edit();
      send('content', ana, ben);
      send('comments', ana, ben);
      ben.editor.commands.setTextSelection(1);
      expect(ben.editor.getJSON()).toEqual(ana.editor.getJSON());
    }
    expect(ben.shows()).toBe(ana.shows());
    expect(written).toBe(0);
  });
});

describe('an editor unlocked later', () => {
  test('writes nothing until the first edit, which adds the paragraph at the end', () => {
    const on = open(document(paragraph('Text'), heading));
    on.editor.setEditable(true);
    expect(on.written.times).toBe(0);
    on.editor.commands.insertContentAt(5, ' here');
    expect(on.editor.getJSON().content?.map(({ type }) => type)).toEqual([
      'paragraph',
      'heading',
      'paragraph',
    ]);
    expect(on.editor.getText()).toContain('Text here');
    expectInStep(on);
  });

  test('links an address as it is typed', () => {
    const on = open(document(paragraph('see'), paragraph('More')));
    on.editor.setEditable(true);
    on.editor.commands.insertContentAt(4, ' example.com');
    on.editor.commands.insertContentAt(16, ' ');
    expect(on.editor.getHTML()).toContain('href="https://example.com"');
    expectInStep(on);
  });

  test('undoes its own edits, and writes nothing once locked again', () => {
    const on = open(document(paragraph('Text'), paragraph('More')));
    on.editor.setEditable(true);
    on.editor.commands.insertContentAt(5, ' here');
    on.editor.commands.undo();
    expect(on.editor.getText()).not.toContain('here');
    on.editor.setEditable(false);
    on.written.times = 0;
    receive(on.doc, document(paragraph('see example.com'), heading));
    on.editor.commands.setTextSelection(2);
    expect(on.written.times).toBe(0);
    expectInStep(on);
  });
});
