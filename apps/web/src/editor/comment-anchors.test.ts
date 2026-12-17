// Where a comment thread is in the open document (`@coauthor/editor/comments`; comments design,
// "Where a highlight is"). Tested here because it needs an editor, so a DOM, which
// `packages/editor`'s tests don't have.
import {
  anchorFor,
  createThread,
  followText,
  placeThread,
  quoteOf,
  readThreads,
  resolveAnchor,
  textRange,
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
  // No repairs: this is about what an anchor says by itself.
  const opened = device({ mayRepair: () => false, ...(content === undefined ? {} : { content }) });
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
      const place = anchor === null ? null : resolveAnchor(state, anchor);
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
    expect(resolveAnchor(state, anchor)).toEqual({ status: 'placed', ...range });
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

  test('resolves after an undo as everyone else resolves it', () => {
    const [a, b] = shared();
    newUndoStep(b);
    remove(b, 'brave new');
    b.editor.commands.undo();
    exchange('content', a, b);
    expect(b.editor.getText()).toContain('brave new');
    expect([a.shows(), b.shows()]).toEqual(['detached', 'detached']);
    const anchorOn = (on: Device) => {
      const [thread] = readThreads(on.comments);
      if (thread === undefined) throw new Error('expected a thread');
      return thread.anchor;
    };
    // Only the device that undid it can follow its text.
    expect(resolveAnchor(b.editor.state, anchorOn(b), true)).toEqual({
      status: 'placed',
      ...b.find('brave new'),
    });
    expect(resolveAnchor(a.editor.state, anchorOn(a), true)).toEqual({ status: 'detached' });
  });

  test.each([
    ['of 9 characters', 'x'.repeat(9), 218],
    ['cut from 600 characters', 'x'.repeat(600), 1400],
  ])('is detached past the stretch limit of a quote %s', (_, quote, limit) => {
    const a = open(`<p>${'a'.repeat(limit + 1)}</p>`);
    const { state } = a.editor;
    const place = (length: number) => {
      const anchor = anchorFor(state, { from: 1, to: 1 + length });
      if (anchor === null) throw new Error('expected an anchor');
      const id = `t${length}`;
      createThread(a.comments, {
        id,
        commentId: 'c',
        authorId: 'ana',
        body: 'Hi',
        anchor,
        quote,
      });
      const thread = readThreads(a.comments).find((each) => each.id === id);
      return thread && placeThread(state, thread).status;
    };
    expect(place(limit)).toBe('placed');
    expect(place(limit + 1)).toBe('detached');
  });
});

describe('following text from one document to the next', () => {
  const BEFORE = '<p>First line</p><p>Hello brave new world</p><p>Last line</p>';

  /** What "brave new" becomes when the document turns from `before` into `after`. */
  function follow(after: string, before = BEFORE, phrase = 'brave new'): string | null {
    const from = open(before);
    const to = open(after).editor.state.doc;
    const range = followText(from.editor.state.doc, to, from.find(phrase));
    return range === null ? null : quoteOf(to, range);
  }

  test.each([
    [
      'Enter before it',
      '<p>First line</p><p>Hello </p><p>brave new world</p><p>Last line</p>',
      'brave new',
    ],
    [
      'Enter inside it',
      '<p>First line</p><p>Hello brave </p><p>new world</p><p>Last line</p>',
      'brave\nnew',
    ],
    [
      'Enter after it',
      '<p>First line</p><p>Hello brave new</p><p> world</p><p>Last line</p>',
      'brave new',
    ],
    [
      'a join to the block above',
      '<p>First lineHello brave new world</p><p>Last line</p>',
      'brave new',
    ],
    ['a heading', '<p>First line</p><h2>Hello brave new world</h2><p>Last line</p>', 'brave new'],
    [
      'a list',
      '<p>First line</p><ul><li><p>Hello brave new world</p></li></ul><p>Last line</p>',
      'brave new',
    ],
    [
      'typing above',
      '<p>So. First line</p><p>Hello brave new world</p><p>Last line</p>',
      'brave new',
    ],
    [
      'typing inside',
      '<p>First line</p><p>Hello brave bold new world</p><p>Last line</p>',
      'brave bold new',
    ],
    ['no change', BEFORE, 'brave new'],
  ])('follows through %s', (_, after, expected) => {
    expect(follow(after)).toBe(expected);
  });

  test.each([
    ['the phrase replaced', '<p>First line</p><p>Hello old world</p><p>Last line</p>'],
    ['the phrase deleted', '<p>First line</p><p>Hello  world</p><p>Last line</p>'],
    ['changes on both sides of it', '<p>1st line</p><p>Hello brave new world</p><p>Last one</p>'],
    ['everything deleted', '<p></p>'],
  ])('gives no answer for %s', (_, after) => {
    expect(follow(after)).toBeNull();
  });

  test('stays on one of two identical words when the other is deleted', () => {
    expect(follow('<p>go stop</p>', '<p>go go stop</p>', 'go')).toMatch(/^go$/);
  });
});
