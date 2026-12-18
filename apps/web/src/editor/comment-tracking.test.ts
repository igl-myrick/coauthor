// Keeping comment threads on their text (`@coauthor/editor/comments`; comments design,
// "Where a highlight is"). Tested here because it needs an editor, so a DOM.
import {
  addReply,
  deleteComment,
  editOrigin,
  newlyDetached,
  threadPlacements,
  type Placement,
} from '@coauthor/editor/comments';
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

describe('an edit that puts the same text back somewhere else', () => {
  const key = (on: Device, name: string) =>
    on.editor.view.someProp('handleKeyDown', (handle) =>
      handle(on.editor.view, new KeyboardEvent('keydown', { key: name })),
    );
  const at = (on: Device, position: number) => on.editor.commands.setTextSelection(position);

  test.each<[string, string, (on: Device) => void]>([
    [
      'a bulleted list made a task list',
      '<ul><li>one</li><li>brave new</li></ul>',
      (on) => {
        at(on, on.find('one').from);
        on.editor.commands.toggleTaskList();
      },
    ],
    [
      'a task list made a numbered list, in a quote',
      '<blockquote><ul data-type="taskList"><li data-type="taskItem">one</li><li data-type="taskItem">brave new</li></ul></blockquote>',
      (on) => {
        at(on, on.find('one').from);
        on.editor.commands.toggleOrderedList();
      },
    ],
    [
      'Backspace after a list',
      '<ul><li>one</li></ul><p>brave new</p>',
      (on) => {
        at(on, on.find('brave').from);
        key(on, 'Backspace');
      },
    ],
    [
      'Tab after a list',
      '<ul><li>one</li></ul><p>brave new</p>',
      (on) => {
        at(on, on.find('brave').from);
        key(on, 'Tab');
      },
    ],
    [
      'Delete before a nested list',
      '<ul><li><p>one</p><ul><li><p>brave new</p><ul><li><p>two</p></li></ul></li></ul></li></ul>',
      (on) => {
        at(on, on.find('one').to);
        key(on, 'Delete');
      },
    ],
  ])('%s', (_, content, edit) => {
    const a = open({ content });
    const b = open();
    syncAll([a, b]);
    a.comment('brave new');
    newUndoStep(b);
    const before = b.editor.getHTML();
    edit(b);
    expect(b.editor.getHTML()).not.toBe(before);
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['brave new', 'brave new']);
    b.editor.commands.undo();
    syncAll([a, b]);
    expect(b.editor.getHTML()).toBe(before);
    expect(shown([a, b])).toEqual(['brave new', 'brave new']);
  });
});

test.each([
  [1, 2],
  [2, 1],
])('two people who type in one empty line both keep their comments (IDs %i, %i)', (...ids) => {
  const [a, b] = pairOf(ids.map((clientId) => open({ clientId })));
  a.editor.commands.setContent('<p>First</p><p></p>');
  syncAll([a, b]);
  a.editor.commands.insertContentAt(8, 'Ana wrote');
  a.comment('Ana wrote', 'of-ana');
  b.editor.commands.insertContentAt(8, 'Ben says');
  newUndoStep(b);
  b.editor.commands.deleteRange({ from: 15, to: 16 });
  b.editor.commands.deleteRange({ from: 14, to: 15 });
  b.editor.commands.insertContentAt(14, 'id');
  b.comment('Ben said', 'of-ben');
  syncAll([a, b]);
  for (const each of [a, b]) {
    expect([each.shows('of-ana'), each.shows('of-ben')]).toEqual(['Ana wrote', 'Ben said']);
  }
});

test('following text writes nothing to the comments, and needs no right to', () => {
  const [a, b] = pairOf(online(2));
  a.editor.setEditable(false);
  const before = Y.encodeStateVector(a.comments);
  b.editor.chain().setTextSelection(b.find('brave').from).splitBlock().run();
  syncAll([a, b]);
  expect(shown([a, b])).toEqual(['brave new', 'brave new']);
  expect(Y.encodeStateVector(a.comments)).toEqual(before);
  expect(Y.encodeStateVector(b.comments)).toEqual(before);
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

  test('typing before a thread takes one transaction: the moved thread is where the change put it', () => {
    const [, b] = pairOf(online(2));
    let transactions = 0;
    const count = () => {
      transactions++;
    };
    b.editor.on('transaction', count);
    b.editor.commands.insertContentAt(1, 'X');
    b.editor.off('transaction', count);
    expect(transactions).toBe(1);
    expect(b.shows()).toBe('brave new');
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
    expect(threadPlacements(b.editor.state).has('second')).toBe(false);
  });
});

// Typing over a phrase: the binding keeps letters the new text shares at either end, which the
// editing device then types again, so none of them stays highlighted (4.10c, note 1).
describe('typed over', () => {
  const typeOver = (on: Device, phrase: string, typed: string) => {
    const { from, to } = on.find(phrase);
    on.editor.view.dispatch(on.editor.state.tr.insertText(typed, from, to));
  };

  test.each([
    ['bold', 'the first letter'],
    ['snow', 'the last letter'],
    ['brew', 'both'],
  ])('with %j, which shares %s, detaches the thread', (typed) => {
    const [a, b] = pairOf(online(2));
    typeOver(b, 'brave new', typed);
    expect(b.editor.getText({ blockSeparator: '|' })).toContain(`Hello ${typed} world`);
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['detached', 'detached']);
  });

  test('and undone, the whole phrase is highlighted again', () => {
    const [a, b] = pairOf(online(2));
    typeOver(b, 'brave new', 'bold');
    syncAll([a, b]);
    b.editor.commands.undo();
    expect(b.editor.getText({ blockSeparator: '|' })).toContain('Hello brave new world');
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['brave new', 'brave new']);
  });

  test('undone and redone, it is detached again', () => {
    const [a, b] = pairOf(online(2));
    typeOver(b, 'brave new', 'bold');
    syncAll([a, b]);
    b.editor.commands.undo();
    syncAll([a, b]);
    b.editor.commands.redo();
    expect(b.editor.getText({ blockSeparator: '|' })).toContain('Hello bold world');
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['detached', 'detached']);
  });

  test('with several letters shared at either end, no letter stays highlighted', () => {
    const [a, b] = pairOf(online(2));
    typeOver(b, 'brave new', 'brand new');
    expect(b.editor.getText({ blockSeparator: '|' })).toContain('Hello brand new world');
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['detached', 'detached']);
  });

  test('kept out of the undo history, undo leaves it detached', () => {
    const [a, b] = pairOf(online(2));
    const { from, to } = b.find('brave new');
    b.editor.view.dispatch(
      b.editor.state.tr.insertText('bold', from, to).setMeta('addToHistory', false),
    );
    b.editor.commands.undo();
    expect(b.editor.getText({ blockSeparator: '|' })).toContain('Hello bold world');
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['detached', 'detached']);
  });

  test('in part, the rest stays highlighted', () => {
    const [a, b] = pairOf(online(2));
    typeOver(b, 'brave', 'bold');
    syncAll([a, b]);
    expect(shown([a, b])).toEqual([' new', ' new']);
  });

  test('typing letters like the first, just before it, leaves them out of the highlight', () => {
    const [a, b] = pairOf(online(2));
    // The binding keeps the phrase's "b" for the first one typed, and adds a new one after it.
    for (const letter of 'bbb') b.editor.commands.insertContentAt(b.find('brave').from, letter);
    expect(b.editor.getText({ blockSeparator: '|' })).toContain('Hello bbbbrave new world');
    syncAll([a, b]);
    expect(shown([a, b])).toEqual(['brave new', 'brave new']);
  });

  // Which device syncs first never changes how Yjs merges; which has the lower client ID does.
  test.each([{ ids: [1, 2] }, { ids: [2, 1] }])(
    'while another device types beside the kept letter, both agree (client IDs $ids)',
    ({ ids }) => {
      clientIds = ids;
      const [a, b] = pairOf(online(2));
      typeOver(a, 'brave new', 'bold');
      // b, apart: "Y" just before "brave", "X" just after its "b".
      b.editor.commands.insertContentAt(b.find('brave').from, 'Y');
      b.editor.commands.insertContentAt(b.find('rave').from, 'X');
      syncAll([a, b]);
      const [one, two] = [a, b].map((on) => on.editor.getText({ blockSeparator: '|' }));
      expect(one).toBe(two);
      // As with a replace: both letters were typed where the old text is, so both go before the
      // replacement, which stays whole.
      expect(one).toBe('First line|Hello YXbold world|Last line');
    },
  );

  // a types "brand new" over "brave new"; b, apart, types "Z" inside the letters the binding kept.
  // a types the whole replacement again after the deleted letters (4.10e), so "Z" goes where it
  // goes with a plain replace in Yjs: before the replacement.
  test.each(
    [
      { gap: 'b|r', at: 'rave' },
      { gap: 'r|a', at: 'ave' },
    ].flatMap((each) => [
      { ...each, ids: [1, 2] },
      { ...each, ids: [2, 1] },
    ]),
  )(
    'a letter typed inside the typed-over letters goes before the replacement, as with a replace (gap $gap, client IDs $ids)',
    ({ at, ids }) => {
      clientIds = ids;
      const [a, b] = pairOf(online(2));
      typeOver(a, 'brave new', 'brand new');
      b.editor.commands.insertContentAt(b.find(at).from, 'Z');
      syncAll([a, b]);
      const [one, two] = [a, b].map((on) => on.editor.getText({ blockSeparator: '|' }));
      expect(one).toBe(two);
      expect(one).toContain('Hello Zbrand new world');
    },
  );

  // Formatting made while a phrase is typed over comes out as with a plain replace (4.10e).
  test.each([{ ids: [1, 2] }, { ids: [2, 1] }])(
    'formatting the kept letters while they are typed over comes out like a replace (client IDs $ids)',
    ({ ids }) => {
      clientIds = ids;
      const [a, b] = pairOf(online(2));
      typeOver(a, 'brave new', 'bold');
      const { from, to } = b.find('brave');
      b.editor.chain().setTextSelection({ from, to }).toggleBold().run();
      syncAll([a, b]);
      const [one, two] = [a, b].map((on) => on.editor.getHTML());
      expect(one).toBe(two);
      expect(one).toContain('Hello bold world');
      expect(one).not.toContain('<strong>');
    },
  );

  // Typing "brave" over "brave new": the binding keeps "brave " and the space ProseMirror kept
  // before "world" goes, so the space after "brave" stands where ProseMirror kept one.
  test.each([{ ids: [1, 2] }, { ids: [2, 1] }])(
    'formatting a phrase while its own first word is pasted over it comes out like a replace (client IDs $ids)',
    ({ ids }) => {
      clientIds = ids;
      const [a, b] = pairOf(online(2));
      typeOver(a, 'brave new', 'brave');
      const { from, to } = b.find('brave');
      b.editor.chain().setTextSelection({ from, to }).toggleBold().run();
      syncAll([a, b]);
      const [one, two] = [a, b].map((on) => on.editor.getHTML());
      expect(one).toBe(two);
      expect(one).toContain('Hello brave world');
      expect(one).not.toContain('<strong>');
      expect(shown([a, b])).toEqual(['detached', 'detached']);
    },
  );

  test.each([{ ids: [1, 2] }, { ids: [2, 1] }])(
    'formatting the end of the phrase while it is typed over makes the replacement all bold or none (client IDs $ids)',
    ({ ids }) => {
      clientIds = ids;
      const [a, b] = pairOf(online(2));
      typeOver(a, 'brave new', 'snow');
      const { from, to } = b.find('new');
      b.editor.chain().setTextSelection({ from, to }).toggleBold().run();
      syncAll([a, b]);
      const [one, two] = [a, b].map((on) => on.editor.getHTML());
      expect(one).toBe(two);
      expect(one).toMatch(/Hello (<strong>snow<\/strong>|snow) world/);
    },
  );

  test.each([{ ids: [1, 2] }, { ids: [2, 1] }])(
    'undoing the typing over, with a letter typed into the retyped ones, brings the phrase and its thread back (client IDs $ids)',
    ({ ids }) => {
      clientIds = ids;
      const [a, b] = pairOf(online(2));
      typeOver(a, 'brave new', 'brand new');
      b.editor.commands.insertContentAt(b.find('rave').from, 'Z');
      syncAll([a, b]);
      a.editor.commands.undo();
      syncAll([a, b]);
      const [one, two] = [a, b].map((on) => on.editor.getText({ blockSeparator: '|' }));
      expect(one).toBe(two);
      expect(one).toBe('First line|Hello bZrave new world|Last line');
      expect(shown([a, b])).toEqual(['bZrave new', 'bZrave new']);
    },
  );
});

describe('telling what detached a thread (4.10f)', () => {
  test('newlyDetached lists threads whose text is gone', () => {
    const placed = { status: 'placed' as const, from: 1, to: 4 };
    const before = new Map<string, Placement>([
      ['a', placed],
      ['b', placed],
      ['c', { status: 'detached' as const }],
      ['d', placed],
    ]);
    const after = new Map<string, Placement>([
      ['a', { status: 'detached' as const }],
      ['b', placed],
      ['c', { status: 'detached' as const }],
      ['d', { status: 'waiting' as const }],
    ]);
    expect(newlyDetached(before, after)).toEqual(['a']);
    expect(newlyDetached(after, after)).toEqual([]);
  });

  test('editOrigin tells this person’s edit, undo and redo from others’', () => {
    const [a, b] = [open({ content: THREE_LINES }), open()];
    if (a === undefined || b === undefined) throw new Error('no devices');
    syncAll([a, b]);
    newUndoStep(a);
    const seen: (string | null)[] = [];
    a.editor.on('transaction', ({ transaction }) => {
      seen.push(editOrigin(transaction, a.editor.state));
    });
    a.editor.commands.insertContentAt(1, 'X');
    newUndoStep(a);
    a.editor.commands.undo();
    a.editor.commands.redo();
    b.editor.commands.insertContentAt(1, 'Y');
    send('content', b, a);
    a.editor.commands.setTextSelection(2);
    // Each edit may bring the tracker's own transaction after it, which changes nothing.
    expect(seen.filter((origin) => origin !== null)).toEqual(['own', 'undo', 'redo', 'others']);
    expect(seen.at(-1)).toBeNull();
  });
});
