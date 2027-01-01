// @vitest-environment jsdom
// A document records whose each editing session is (overlapping edits design, §5).
import { Editor } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { editorExtensions, readSessionUsers, rebuildContent, recordSessionUser } from './index';

const ANA = '0190a000-0000-7000-8000-00000000000a';
const BEN = '0190a000-0000-7000-8000-00000000000b';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A device whose session is `userId`'s, with an editor on `doc`. */
function open(userId: string, doc = new Y.Doc()) {
  const stop = recordSessionUser(doc, userId);
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(doc),
  });
  cleanups.push(() => {
    editor.destroy();
  }, stop);
  return { doc, editor, stop, type: (text: string) => editor.commands.insertContent(text) };
}

/** A doc with `text` in it, written by someone whose session isn't recorded. */
function written(text: string): Y.Doc {
  const doc = new Y.Doc();
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(doc),
  });
  editor.commands.setContent(`<p>${text}</p>`);
  editor.destroy();
  return doc;
}

const give = (to: Y.Doc, from: Y.Doc) => {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from), 'remote');
};

test('the first edit records whose session it is', () => {
  const { doc, type } = open(ANA);
  type('a');
  expect(readSessionUsers(doc)).toEqual(new Map([[doc.clientID, ANA]]));
});

test('opening a document writes nothing', () => {
  const doc = new Y.Doc();
  give(doc, written('hello'));
  const before = Y.encodeStateVector(doc);
  const { editor } = open(ANA, doc);
  expect(editor.getText()).toBe('hello');
  expect(Y.encodeStateVector(doc)).toEqual(before);
});

test("someone else's edit records nothing", () => {
  const { doc, editor } = open(ANA);
  give(doc, written('hello'));
  expect(editor.getText()).toBe('hello');
  expect(readSessionUsers(doc).size).toBe(0);
});

test('later edits write no more', () => {
  const { doc, type } = open(ANA);
  let changes = 0;
  doc.getMap('sessionUsers').observe(() => (changes += 1));
  type('a');
  type('b');
  expect(changes).toBe(1);
});

test('a session that gets a new client ID is recorded again', () => {
  const { doc, type } = open(ANA);
  type('a');
  const first = doc.clientID;
  doc.clientID = first + 1;
  type('b');
  expect(readSessionUsers(doc)).toEqual(
    new Map([
      [first, ANA],
      [first + 1, ANA],
    ]),
  );
});

test('undo takes the text away, not the record', () => {
  const { doc, editor, type } = open(ANA);
  type('a');
  expect(editor.getText()).toBe('a');
  editor.commands.undo();
  expect(editor.getText()).toBe('');
  expect(readSessionUsers(doc).get(doc.clientID)).toBe(ANA);
});

test('two devices agree, whichever update comes first', () => {
  const ana = open(ANA);
  const ben = open(BEN);
  ana.type('from ana');
  ben.type('from ben');
  const one = new Y.Doc();
  const two = new Y.Doc();
  give(one, ana.doc);
  give(one, ben.doc);
  give(two, ben.doc);
  give(two, ana.doc);
  expect(readSessionUsers(one)).toEqual(readSessionUsers(two));
  expect(readSessionUsers(one)).toEqual(
    new Map([
      [ana.doc.clientID, ANA],
      [ben.doc.clientID, BEN],
    ]),
  );
});

test('junk is skipped', () => {
  const doc = new Y.Doc();
  const map = doc.getMap('sessionUsers');
  for (const key of ['x', '-1', '1.5', '', '007', '99999999999999999999']) map.set(key, ANA);
  map.set('7', 'not-a-uuid');
  map.set('8', 5);
  map.set('9', new Y.Map());
  map.set('10', ANA);
  expect(readSessionUsers(doc)).toEqual(new Map([[10, ANA]]));
});

test('a copy leaves it out', () => {
  const { doc, type } = open(ANA);
  type('a');
  expect(readSessionUsers(doc).size).toBe(1);
  expect(readSessionUsers(rebuildContent(doc)).size).toBe(0);
});

test('nothing is recorded after stopping', () => {
  const { doc, stop, type } = open(ANA);
  stop();
  type('a');
  expect(readSessionUsers(doc).size).toBe(0);
});
