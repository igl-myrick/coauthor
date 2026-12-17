// Where a comment thread is in the open document (`@coauthor/editor/comments`; comments design,
// "Where a highlight is"). Tested here because it needs an editor, so a DOM, which
// `packages/editor`'s tests don't have.
import {
  anchorFor,
  MAX_ANCHOR_RUNS,
  placeThread,
  quoteOf,
  textRange,
  threadPlacements,
  type Range,
} from '@coauthor/editor/comments';
import type { JSONContent } from '@tiptap/react';
import { afterEach, describe, expect, test } from 'vitest';
import {
  device,
  EVERY_KIND,
  exchange,
  newUndoStep,
  send,
  type Device,
} from '../test/comment-devices';

const devices: Device[] = [];

afterEach(() => {
  for (const opened of devices.splice(0)) opened.destroy();
});

function open(content?: JSONContent | string): Device {
  const opened = device(content === undefined ? {} : { content });
  devices.push(opened);
  return opened;
}

/** Two devices with the same text, and a thread on "brave new". */
function shared(): [Device, Device] {
  const a = open('<p>Hello brave new world</p><p>Last line</p>');
  const b = open();
  exchange('content', a, b);
  a.comment('brave new');
  exchange('comments', a, b);
  return [a, b];
}

const remove = (on: Device, phrase: string) => on.editor.commands.deleteRange(on.find(phrase));

test('every character of every kind of content comes back exactly', () => {
  const { editor } = open(EVERY_KIND);
  const { state } = editor;
  const wrong: unknown[] = [];
  let checked = 0;
  state.doc.descendants((node, pos) => {
    for (let index = 0; index < (node.text?.length ?? 0); index++) {
      const range = { from: pos + index, to: pos + index + 1 };
      const anchor = anchorFor(state, range);
      const place = anchor === null ? null : placeThread(state, { anchor, quoteLength: 1 });
      if (JSON.stringify(place) !== JSON.stringify({ status: 'placed', ...range })) {
        wrong.push([range, node.text, place]);
      }
      checked += 1;
    }
  });
  expect(wrong).toEqual([]);
  expect(checked).toBeGreaterThan(80);
});

describe('a selection', () => {
  const CONTENT = '<p></p><p>One</p><hr><p>Two<br>three<br></p><p></p>';
  const whole = (on: Device): Range => ({ from: 0, to: on.editor.state.doc.content.size });

  test.each<[string, (on: Device) => Range, string]>([
    ['of everything', whole, 'One\nTwo\nthree'],
    ['from an empty paragraph', (on) => ({ from: 1, to: on.find('One').to }), 'One'],
    ['across a rule', (on) => ({ from: on.find('ne').from, to: on.find('Tw').to }), 'ne\nTw'],
    [
      'ending on a line break',
      (on) => ({ from: on.find('three').from, to: on.find('three').to + 1 }),
      'three',
    ],
  ])('%s becomes the text in it', (_, select, quote) => {
    const on = open(CONTENT);
    const { state } = on.editor;
    const range = textRange(state.doc, select(on));
    if (range === null) throw new Error('expected text');
    expect(quoteOf(state.doc, range)).toBe(quote);
    const anchor = anchorFor(state, range);
    if (anchor === null) throw new Error('expected an anchor');
    expect(placeThread(state, { anchor, quoteLength: quote.length })).toEqual({
      status: 'placed',
      ...range,
    });
  });

  test.each<[string, (on: Device) => Range]>([
    ['of an empty paragraph', () => ({ from: 1, to: 1 })],
    ['of a rule', (on) => ({ from: on.find('One').to + 1, to: on.find('Two').from - 1 })],
    ['of nothing', (on) => ({ from: on.find('One').from, to: on.find('One').from })],
    ['of a line break', (on) => ({ from: on.find('Two').to, to: on.find('three').from })],
  ])('%s has no text to comment on', (_, select) => {
    const on = open(CONTENT);
    expect(textRange(on.editor.state.doc, select(on))).toBeNull();
  });
});

describe('a highlight', () => {
  test('stays the same when text is typed beside it, and grows when it is typed inside', () => {
    const [a, b] = shared();
    b.editor.commands.insertContentAt(b.find('brave').from, 'X');
    b.editor.commands.insertContentAt(b.find('new').to, 'Y');
    expect(b.shows()).toBe('brave new');
    b.editor.commands.insertContentAt(b.find('new').from, 'bold ');
    exchange('content', a, b);
    expect([a.shows(), b.shows()]).toEqual(['brave bold new', 'brave bold new']);
  });

  test.each([
    ['brave ', 'new'],
    ['new', 'brave '],
  ])('shrinks when "%s" is deleted', (phrase, left) => {
    const [a, b] = shared();
    remove(b, phrase);
    exchange('content', a, b);
    expect([a.shows(), b.shows()]).toEqual([left, left]);
  });

  test('is detached once all its text is deleted', () => {
    const [a, b] = shared();
    remove(b, 'brave new');
    exchange('content', a, b);
    expect([a.shows(), b.shows()]).toEqual(['detached', 'detached']);
  });

  test('is detached once its paragraph is deleted', () => {
    const [a, b] = shared();
    const { from } = b.find('Last');
    b.editor.commands.deleteRange({ from: 0, to: from - 1 });
    exchange('content', a, b);
    expect([a.shows(), b.shows()]).toEqual(['detached', 'detached']);
  });

  test('is detached when only the gap between two paragraphs is left', () => {
    const a = open('<p>Keep one</p><p>two keep</p>');
    a.comment('onetwo');
    expect(a.shows()).toBe('one\ntwo');
    remove(a, 'one');
    remove(a, 'two');
    expect(a.shows()).toBe('detached');
  });

  test('waits for text that has not arrived, then is placed', () => {
    const a = open('<p>Hello brave new world</p>');
    const b = open();
    a.comment('brave new');
    send('comments', a, b);
    expect(b.shows()).toBe('waiting');
    send('content', a, b);
    expect(b.shows()).toBe('brave new');
  });

  test('follows text that was deleted and brought back, on every device', () => {
    const [a, b] = shared();
    newUndoStep(b);
    remove(b, 'brave new');
    b.editor.commands.undo();
    exchange('content', a, b);
    expect([a.shows(), b.shows()]).toEqual(['brave new', 'brave new']);
  });

  test.each([
    ['inside', 'he', 'l', 'hello there'],
    ['a few letters, inside', 'hel', 'lohel', 'hello there'],
  ])('is whole when letters like its own are typed %s', (_, before, typed, phrase) => {
    const a = open(`<p>So ${phrase} again</p>`);
    a.comment(phrase);
    a.editor.commands.insertContentAt(a.find(before).to, typed);
    expect(a.shows()).toBe(before + typed + phrase.slice(before.length));
  });

  test('is on one copy when two devices made one each, the same on both', () => {
    for (const [first, second] of [
      [1, 2],
      [2, 1],
    ] as const) {
      const a = device({ content: '<p>Hello brave new world</p>', clientId: first });
      const b = device({ clientId: second });
      devices.push(a, b);
      exchange('content', a, b);
      a.comment('brave new');
      exchange('comments', a, b);
      a.editor.chain().setTextSelection(a.find('brave').from).splitBlock().run();
      b.editor.chain().setTextSelection(b.find('Hello').from).setHeading({ level: 1 }).run();
      exchange('content', a, b);
      expect(a.editor.getText().split('brave new')).toHaveLength(3);
      expect([a.shows(), b.shows()]).toEqual(['brave new', 'brave new']);
      expect(placeOn(a)).toEqual(placeOn(b));
    }
  });

  test('covers a phrase of more letters than an anchor can name one by one', () => {
    const count = MAX_ANCHOR_RUNS + 100;
    const a = open(
      Array.from({ length: count }, (__, index) => `<p>line ${index}</p>`).join('') + '<p>end</p>',
    );
    const all = a.editor.getText({ blockSeparator: '' });
    a.comment(all);
    expect(a.shows().startsWith('line 0\nline 1\n')).toBe(true);
    expect(a.shows().endsWith(`line ${count - 1}\nend`)).toBe(true);
  });

  test('is the same in an editor state that has no view', () => {
    const [a] = shared();
    const { state } = a.editor;
    const typed = state.apply(state.tr.insertText('X', 1));
    // Its text isn't in the Y.Doc, so its letters can't be named.
    expect(anchorFor(typed, { from: 1, to: 3 })).toBeNull();
  });
});

const placeOn = (on: Device) => threadPlacements(on.editor.state).get('thread');
