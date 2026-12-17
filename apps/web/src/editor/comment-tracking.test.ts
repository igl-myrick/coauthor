// Keeping comment threads on their text (`@coauthor/editor/comments`; comments design,
// "Repair"). Tested here because it needs an editor, so a DOM.
import { addReply, deleteComment, threadPlacements } from '@coauthor/editor/comments';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import {
  device,
  EDITS,
  exchange,
  newUndoStep,
  send,
  syncAll,
  THREE_LINES,
  type Device,
} from '../test/comment-devices';

const devices: Device[] = [];

afterEach(() => {
  for (const opened of devices.splice(0)) opened.destroy();
  clientIds = [];
});

function open(options?: Parameters<typeof device>[0]): Device {
  const opened = device(options);
  devices.push(opened);
  return opened;
}

/** The devices' Yjs client IDs, which decide how edits made at the same place merge. */
let clientIds: readonly number[] = [];

/** Devices with the same text; the first has a thread on "brave new" that only it knows. */
function offline(count: number, options?: Parameters<typeof device>[0]): Device[] {
  const idOf = (index: number) => ({ clientId: clientIds[index] ?? index + 1 });
  const all = [open({ content: THREE_LINES, ...idOf(0) })];
  while (all.length < count) all.push(open({ ...options, ...idOf(all.length) }));
  syncAll(all);
  all[0]?.comment('brave new');
  for (const each of all) newUndoStep(each);
  return all;
}

/** As `offline`, and then everyone has the thread. */
function online(count: number, options?: Parameters<typeof device>[0]): Device[] {
  const all = offline(count, options);
  syncAll(all);
  return all;
}

const shown = (all: Device[]) => all.map((each) => each.shows());
const pairOf = (all: Device[]) => all as [Device, Device];
const remove = (on: Device, phrase: string) => on.editor.commands.deleteRange(on.find(phrase));

describe.each([
  { ids: [1, 2, 3], order: 'the commenter has the lowest client ID' },
  { ids: [3, 2, 1], order: 'the commenter has the highest client ID' },
])('an edit on a device that has the thread ($order)', ({ ids }) => {
  beforeEach(() => {
    clientIds = ids;
  });

  test.each(EDITS)('%s', (_, edit, shows) => {
    const [a, b] = pairOf(online(2));
    edit(b);
    expect(b.shows()).toBe(shows);
    syncAll([a, b]);
    expect(shown([a, b])).toEqual([shows, shows]);
  });

  test.each(EDITS)('%s, then undone', (_, edit) => {
    const [a, b] = pairOf(online(2));
    edit(b);
    syncAll([a, b]);
    while (b.editor.can().undo()) b.editor.commands.undo();
    expect(b.shows()).toBe('brave new');
    syncAll([a, b]);
    const later = open();
    syncAll([a, later]);
    expect(shown([a, b, later])).toEqual(['brave new', 'brave new', 'brave new']);
  });

  test('deleted in two steps, then both undone', () => {
    const [a, b] = pairOf(online(2));
    remove(b, 'new');
    newUndoStep(b);
    remove(b, 'brave ');
    expect(b.shows()).toBe('detached');
    b.editor.commands.undo();
    expect(b.shows()).toBe('brave ');
    b.editor.commands.undo();
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['brave new', 'brave new']);
  });

  test('deleted, then undone after someone else edited around it', () => {
    const [a, b] = pairOf(online(2));
    remove(b, 'brave new');
    syncAll([a, b]);
    a.editor.commands.insertContentAt(a.find('world').from, 'wide ');
    a.editor.commands.insertContentAt(a.find('First').from, 'The ');
    syncAll([a, b]);
    b.editor.commands.undo();
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['brave new', 'brave new']);
  });
});

// The case the maintainer asked to have tested (2026-12-16).
describe.each([
  { ids: [1, 2, 3], order: 'the commenter has the lowest client ID' },
  { ids: [3, 2, 1], order: 'the commenter has the highest client ID' },
])('an edit made before the thread arrived ($order)', ({ ids }) => {
  beforeEach(() => {
    clientIds = ids;
  });

  const orders: [string, (a: Device, b: Device, c: Device) => void][] = [
    [
      'content first',
      (a, b) => {
        exchange('content', a, b);
        exchange('comments', a, b);
      },
    ],
    [
      'comments first',
      (a, b) => {
        exchange('comments', a, b);
        exchange('content', a, b);
      },
    ],
    [
      'through a third device while the commenter is away',
      (a, b, c) => {
        exchange('comments', a, c);
        exchange('comments', c, b);
        exchange('content', c, b);
      },
    ],
  ];
  describe.each(orders)('%s', (_, arrive) => {
    test.each(EDITS)('%s', (__, edit, shows) => {
      const all = offline(3) as [Device, Device, Device];
      edit(all[1]);
      arrive(...all);
      syncAll(all);
      expect(shown(all)).toEqual([shows, shows, shows]);
    });
  });
});

describe('a highlight never moves to text it was not on', () => {
  /** Selects `phrase` and types `text` over it, a letter at a time. */
  function typeOver(on: Device, phrase: string, text: string) {
    const { from, to } = on.find(phrase);
    const { view } = on.editor;
    [...text].forEach((letter, index) => {
      view.dispatch(
        view.state.tr.insertText(letter, from + index, index === 0 ? to : from + index),
      );
    });
  }

  test.each([
    ['the phrase', 'brave new', 'old', 'detached'],
    ['the phrase', 'brave new', 'Something else', 'detached'],
    ['its last word', 'new', 'old', 'brave '],
    ['its first word', 'brave', 'old', ' new'],
  ])('typing over %s (%s) with "%s"', (_, phrase, text, shows) => {
    const [a, b] = pairOf(online(2));
    typeOver(b, phrase, text);
    expect(b.editor.getText()).toContain(text);
    syncAll([a, b]);
    expect(shown([a, b])).toEqual([shows, shows]);
  });

  test('pasting over the phrase', () => {
    const [a, b] = pairOf(online(2));
    b.editor.commands.insertContentAt(b.find('brave new'), 'Quite different');
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['detached', 'detached']);
  });

  describe.each([[[1, 2]], [[2, 1]]])('an undo of something else, with client IDs %j', (ids) => {
    beforeEach(() => {
      clientIds = ids;
    });

    /** Edits `on` somewhere else, and undoes that. */
    function undoElsewhere(on: Device) {
      newUndoStep(on);
      on.editor.commands.insertContentAt(on.find('Last line').to, 'X');
      on.editor.commands.undo();
    }

    test('leaves a highlight where it is', () => {
      const [a, b] = pairOf(online(2));
      a.editor.chain().setTextSelection(a.find('brave').from).splitBlock().run();
      b.editor.commands.insertContentAt(b.find('new').from, 'and surprisingly bold ');
      syncAll([a, b]);
      const before = shown([a, b]);
      expect(before[0]).toContain('brave');
      undoElsewhere(a);
      syncAll([a, b]);
      expect(shown([a, b])).toEqual(before);
    });

    test('finds a phrase deleted letter by letter', () => {
      const [a, b] = pairOf(online(2));
      newUndoStep(b);
      for (let length = 'brave new'.length; length > 0; length--) {
        const { from } = b.find('brave new'.slice(0, length));
        b.editor.commands.deleteRange({ from: from + length - 1, to: from + length });
        if (length === 4) newUndoStep(b);
      }
      syncAll([a, b]);
      // Give or take a space: with one on each side, Yjs can't tell which was deleted.
      for (const left of shown([a, b])) expect(left.replace('detached', '').trim()).toBe('');
      b.editor.commands.undo();
      syncAll([a, b]);
      expect(shown([a, b]).map((text) => text.trim())).toEqual(['bra', 'bra']);
      b.editor.commands.undo();
      syncAll([a, b]);
      expect(shown([a, b]).map((text) => text.trim())).toEqual(['brave new', 'brave new']);
    });

    test('leaves a detached thread detached', () => {
      const [a, b] = pairOf(online(2));
      a.editor.chain().setTextSelection(a.find('brave').from).splitBlock().run();
      b.editor.commands.insertContentAt(b.find('new').from, 'and surprisingly bold ');
      syncAll([a, b]);
      remove(a, 'brave new');
      syncAll([a, b]);
      expect(shown([a, b])).toEqual(['detached', 'detached']);
      undoElsewhere(a);
      syncAll([a, b]);
      expect(shown([a, b])).toEqual(['detached', 'detached']);
    });
  });
});

describe('repairs', () => {
  test('stop once everyone has synced', () => {
    const all = online(3);
    for (const [index, each] of all.entries()) {
      each.editor
        .chain()
        .setTextSelection(each.find(['brave', 'Hello', 'world'][index] ?? '').from)
        .splitBlock()
        .run();
    }
    syncAll(all);
    const before = all.map((each) => each.repairs);
    expect(before.some((count) => count > 0)).toBe(true);
    syncAll(all);
    syncAll(all);
    expect(all.map((each) => each.repairs)).toEqual(before);
    expect(new Set(shown(all)).size).toBe(1);
  });

  test('are not made by someone who may not write comments, who still sees others make them', () => {
    const [a, b] = pairOf(online(2, { mayRepair: () => false }));
    const before = Y.encodeStateVector(b.comments);
    b.editor.chain().setTextSelection(b.find('brave').from).splitBlock().run();
    expect(b.repairs).toBe(0);
    expect(Y.encodeStateVector(b.comments)).toEqual(before);
    expect(b.shows()).toBe('detached');
    send('content', b, a);
    expect(a.repairs).toBe(1);
    send('comments', a, b);
    expect(b.shows()).toBe('brave new');
  });

  test('ask again each time whether they may be made', () => {
    let may = true;
    const [, b] = pairOf(online(2, { mayRepair: () => may }));
    b.editor.chain().setTextSelection(b.find('brave').from).splitBlock().run();
    expect(b.repairs).toBe(1);
    may = false;
    b.editor.chain().setTextSelection(b.find('new').from).splitBlock().run();
    expect(b.repairs).toBe(1);
  });

  test('are made on a read-only editor too, for an edit that arrives', () => {
    const [a, b] = pairOf(online(2, { mayRepair: () => false }));
    a.editor.setEditable(false);
    b.editor.chain().setTextSelection(b.find('brave').from).splitBlock().run();
    send('content', b, a);
    expect(a.repairs).toBe(1);
    expect(a.shows()).toBe('brave new');
  });

  test('change no content, and are not undone', () => {
    const [a, b] = pairOf(online(2));
    b.editor.chain().setTextSelection(b.find('brave').from).splitBlock().run();
    send('content', b, a);
    expect(a.repairs).toBe(1);
    expect(Y.encodeStateVector(a.content)).toEqual(Y.encodeStateVector(b.content));
    expect(b.repairs).toBe(1);
    b.editor.commands.undo();
    expect(b.editor.getText()).toContain('Hello brave new world');
    expect(b.shows()).toBe('brave new');
    expect(b.editor.can().undo()).toBe(false);
  });

  test('are not made for a word that was deleted, until that is undone', () => {
    const [a, b] = pairOf(online(2));
    remove(b, 'new');
    syncAll([a, b]);
    expect([a.repairs, b.repairs]).toEqual([0, 0]);
    expect(shown([a, b])).toEqual(['brave ', 'brave ']);
    b.editor.commands.undo();
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['brave new', 'brave new']);
  });

  test('leave everything else in the thread alone', () => {
    const [, b] = pairOf(online(2));
    const thread = () => {
      const { anchor, ...rest } = (
        b.comments.getMap('threads').get('thread') as Y.Map<unknown>
      ).toJSON() as Record<string, unknown>;
      return { anchor: JSON.stringify(anchor), rest };
    };
    const before = thread();
    b.editor.chain().setTextSelection(b.find('brave').from).splitBlock().run();
    expect(thread().anchor).not.toBe(before.anchor);
    expect(thread().rest).toEqual(before.rest);
  });
});

describe('placements', () => {
  test('are there as soon as an editor opens on stored content', () => {
    const [a] = online(1) as [Device];
    const later = open();
    send('comments', a, later);
    send('content', a, later);
    expect(later.shows()).toBe('brave new');
  });

  test('turn from waiting to detached when the text arrives already deleted', () => {
    const a = open();
    const b = open();
    a.editor.commands.setContent('<p>Keep</p>');
    syncAll([a, b]);
    a.editor.commands.insertContentAt(a.find('Keep').to, ' brave new');
    a.comment('brave new');
    send('comments', a, b);
    expect(b.shows()).toBe('waiting');
    remove(a, ' brave new');
    const before = b.editor.state.doc;
    send('content', a, b);
    expect(b.editor.state.doc.eq(before)).toBe(true);
    expect(b.shows()).toBe('detached');
  });

  test('follow threads that arrive, are hidden and come back', () => {
    const [a, b] = pairOf(online(2));
    a.comment('Last', 'second');
    send('comments', a, b);
    expect(b.shows('second')).toBe('Last');
    deleteComment(a.comments, 'second', 'second-first');
    send('comments', a, b);
    expect([...threadPlacements(b.editor.state).keys()]).toEqual(['thread']);
    addReply(a.comments, 'second', { id: 'reply', authorId: 'ben', body: 'Hi' });
    send('comments', a, b);
    expect(b.shows('second')).toBe('Last');
  });

  test('are the same map while nothing moves', () => {
    const [, b] = pairOf(online(2));
    const before = threadPlacements(b.editor.state);
    b.editor.commands.insertContentAt(b.find('Last line').to, ' typed');
    expect(threadPlacements(b.editor.state)).toBe(before);
    b.editor.commands.insertContentAt(1, 'X');
    expect(threadPlacements(b.editor.state)).not.toBe(before);
  });

  test('are empty without comments to track', () => {
    const a = open({ content: THREE_LINES });
    expect(threadPlacements(a.editor.state).size).toBe(0);
  });

  test('stop with the editor', () => {
    const [a, b] = pairOf(online(2));
    b.editor.destroy();
    a.editor.chain().setTextSelection(a.find('brave').from).splitBlock().run();
    a.comment('Last', 'second');
    send('comments', a, b);
    send('content', a, b);
    expect(b.repairs).toBe(0);
  });
});
