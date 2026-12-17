import { describe, expect, it, test } from 'vitest';
import * as Y from 'yjs';
import {
  addReply,
  createThread,
  deleteComment,
  editComment,
  mayChangeComment,
  mayResolveThread,
  readThreads,
  reopenThread,
  replaceAnchor,
  resolveThread,
  threadsMap,
  type Anchor,
} from './comments';

const T0 = new Date('2026-12-16T10:00:00.000Z');
const T1 = new Date('2026-12-16T11:00:00.000Z');

/** An anchor on characters `from` to `to` of some text. */
function anchorOn(from = 0, to = 5): Anchor {
  const text = new Y.Doc().getText('t');
  text.insert(0, 'some text to point at');
  const encode = (index: number, assoc: number) =>
    Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index, assoc));
  return { from: encode(from, 0), to: encode(to, -1) };
}
const ANCHOR = anchorOn();

function start(doc: Y.Doc, id = 't1', overrides: { body?: string; quote?: string } = {}): boolean {
  return createThread(
    doc,
    {
      id,
      commentId: `${id}-c1`,
      authorId: 'ana',
      body: 'First',
      anchor: ANCHOR,
      quote: 'brave new',
      ...overrides,
    },
    T0,
  );
}

function send(from: Y.Doc, to: Y.Doc): void {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
}

function sync(a: Y.Doc, b: Y.Doc): void {
  send(a, b);
  send(b, a);
}

/** Two devices holding thread `t1`; the first has the lower Yjs client ID when `lowFirst`. */
function pair(lowFirst = true): [Y.Doc, Y.Doc] {
  const a = new Y.Doc();
  const b = new Y.Doc();
  a.clientID = lowFirst ? 1 : 2;
  b.clientID = lowFirst ? 2 : 1;
  start(a);
  sync(a, b);
  return [a, b];
}

const only = (doc: Y.Doc) => {
  const [thread, ...rest] = readThreads(doc);
  if (thread === undefined || rest.length > 0) throw new Error('expected one thread');
  return thread;
};

describe('writing', () => {
  it('creates a thread with its first comment', () => {
    const doc = new Y.Doc();
    expect(start(doc, 't1', { body: '  First \n' })).toBe(true);
    expect(readThreads(doc)).toEqual([
      {
        id: 't1',
        createdBy: 'ana',
        createdAt: T0.toISOString(),
        anchor: ANCHOR,
        quote: 'brave new',
        quoteLength: 9,
        resolved: null,
        comments: [
          {
            id: 't1-c1',
            authorId: 'ana',
            body: 'First',
            createdAt: T0.toISOString(),
            editedAt: null,
            deleted: false,
          },
        ],
      },
    ]);
  });

  test.each([
    ['empty', ''],
    ['blank', ' \n '],
    ['too long', 'x'.repeat(10_001)],
  ])('refuses a body that is %s, writing nothing', (_, body) => {
    const doc = new Y.Doc();
    expect(start(doc, 't1', { body })).toBe(false);
    start(doc);
    const before = Y.encodeStateVector(doc);
    expect(addReply(doc, 't1', { id: 'c2', authorId: 'ben', body })).toBe(false);
    expect(editComment(doc, 't1', 't1-c1', body)).toBe(false);
    expect(Y.encodeStateVector(doc)).toEqual(before);
  });

  it('takes a body of exactly the limit', () => {
    const doc = new Y.Doc();
    expect(start(doc, 't1', { body: 'x'.repeat(10_000) })).toBe(true);
  });

  it('never replaces a thread or repeats a comment ID', () => {
    const doc = new Y.Doc();
    start(doc);
    expect(start(doc, 't1', { body: 'Other' })).toBe(false);
    expect(addReply(doc, 't1', { id: 't1-c1', authorId: 'ben', body: 'Again' })).toBe(false);
    expect(only(doc).comments.map((c) => c.body)).toEqual(['First']);
  });

  it('is false for a thread or comment that is not there', () => {
    const doc = new Y.Doc();
    start(doc);
    const before = Y.encodeStateVector(doc);
    expect(addReply(doc, 'no', { id: 'c2', authorId: 'ben', body: 'Hi' })).toBe(false);
    expect(editComment(doc, 't1', 'no', 'Hi')).toBe(false);
    expect(deleteComment(doc, 't1', 'no')).toBe(false);
    expect(resolveThread(doc, 'no', 'ana')).toBe(false);
    expect(reopenThread(doc, 'no')).toBe(false);
    expect(replaceAnchor(doc, 'no', ANCHOR, null)).toBe(false);
    expect(Y.encodeStateVector(doc)).toEqual(before);
  });

  it('cuts a long quote, between characters, and keeps its length', () => {
    const doc = new Y.Doc();
    start(doc, 't1', { quote: 'x'.repeat(700) });
    expect(only(doc).quote).toHaveLength(500);
    expect(only(doc).quoteLength).toBe(700);
    const emoji = new Y.Doc();
    start(emoji, 't1', { quote: `${'x'.repeat(499)}😀 and more` });
    expect(only(emoji).quote).toBe('x'.repeat(499));
  });

  it('edits a comment, and notes when', () => {
    const doc = new Y.Doc();
    start(doc);
    expect(editComment(doc, 't1', 't1-c1', ' Better ', T1)).toBe(true);
    expect(only(doc).comments[0]).toMatchObject({ body: 'Better', editedAt: T1.toISOString() });
  });

  it('writes each change as one transaction', () => {
    const doc = new Y.Doc();
    let updates = 0;
    doc.on('update', () => (updates += 1));
    start(doc);
    addReply(doc, 't1', { id: 'c2', authorId: 'ben', body: 'Hi' });
    editComment(doc, 't1', 'c2', 'Hello');
    resolveThread(doc, 't1', 'ana');
    reopenThread(doc, 't1');
    deleteComment(doc, 't1', 'c2');
    expect(updates).toBe(6);
  });

  it('replaces an anchor whole, with the origin given', () => {
    const doc = new Y.Doc();
    start(doc);
    const origin = Symbol('repair');
    const origins: unknown[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => origins.push(tr.origin));
    const next = anchorOn(2, 9);
    expect(replaceAnchor(doc, 't1', next, origin)).toBe(true);
    expect(only(doc).anchor).toEqual(next);
    expect(origins).toContain(origin);
  });
});

describe('resolving', () => {
  it('resolves and reopens', () => {
    const doc = new Y.Doc();
    start(doc);
    expect(resolveThread(doc, 't1', 'ben', T1)).toBe(true);
    expect(only(doc).resolved).toEqual({ at: T1.toISOString(), by: 'ben' });
    expect(reopenThread(doc, 't1')).toBe(true);
    expect(only(doc).resolved).toBeNull();
  });

  it('keeps who resolved it first', () => {
    const doc = new Y.Doc();
    start(doc);
    resolveThread(doc, 't1', 'ben', T0);
    expect(resolveThread(doc, 't1', 'ana', T1)).toBe(true);
    expect(only(doc).resolved).toEqual({ at: T0.toISOString(), by: 'ben' });
  });

  it('reopens with a reply', () => {
    const doc = new Y.Doc();
    start(doc);
    resolveThread(doc, 't1', 'ben');
    addReply(doc, 't1', { id: 'c2', authorId: 'ana', body: 'Wait' });
    expect(only(doc).resolved).toBeNull();
  });

  test.each([true, false])(
    'stays resolved when someone replies to it offline as open (low client first: %s)',
    (lowFirst) => {
      const [a, b] = pair(lowFirst);
      resolveThread(a, 't1', 'ana', T1);
      addReply(b, 't1', { id: 'c2', authorId: 'ben', body: 'Hi' });
      sync(a, b);
      for (const doc of [a, b]) {
        expect(only(doc).resolved).toEqual({ at: T1.toISOString(), by: 'ana' });
        expect(only(doc).comments).toHaveLength(2);
      }
    },
  );
});

describe('deleting', () => {
  test.each([true, false])(
    'wins over an edit made at the same time (low client first: %s)',
    (lowFirst) => {
      const [a, b] = pair(lowFirst);
      addReply(a, 't1', { id: 'c2', authorId: 'ana', body: 'secret' });
      sync(a, b);
      deleteComment(a, 't1', 'c2');
      editComment(b, 't1', 'c2', 'still secret');
      sync(a, b);
      for (const doc of [a, b]) {
        expect(only(doc).comments[1]).toMatchObject({ body: '', deleted: true });
      }
    },
  );

  it('takes the text out of the current state', () => {
    const doc = new Y.Doc();
    start(doc);
    addReply(doc, 't1', { id: 'c2', authorId: 'ana', body: 'secret' });
    deleteComment(doc, 't1', 'c2');
    const opened = new Y.Doc();
    send(doc, opened);
    expect(JSON.stringify(threadsMap(opened).toJSON())).not.toContain('secret');
  });

  it('leaves a deleted comment alone afterwards', () => {
    const doc = new Y.Doc();
    start(doc);
    addReply(doc, 't1', { id: 'c2', authorId: 'ana', body: 'Hi' });
    deleteComment(doc, 't1', 'c2');
    expect(editComment(doc, 't1', 'c2', 'Back')).toBe(false);
    expect(deleteComment(doc, 't1', 'c2')).toBe(false);
  });

  it('hides a thread with nothing left, until a reply made meanwhile arrives', () => {
    const [a, b] = pair();
    deleteComment(a, 't1', 't1-c1');
    expect(readThreads(a)).toEqual([]);
    addReply(b, 't1', { id: 'c2', authorId: 'ben', body: 'Hi' });
    sync(a, b);
    for (const doc of [a, b]) {
      expect(only(doc).comments.map((c) => c.body)).toEqual(['', 'Hi']);
    }
  });
});

test('devices converge whatever order changes arrive in', () => {
  const base = new Y.Doc();
  start(base, 't1');
  start(base, 't2');
  const changes: ((doc: Y.Doc) => void)[] = [
    (doc) => {
      addReply(doc, 't1', { id: 'a2', authorId: 'ana', body: 'From Ana' });
      resolveThread(doc, 't2', 'ana', T1);
      editComment(doc, 't1', 't1-c1', 'Edited by Ana', T1);
    },
    (doc) => {
      addReply(doc, 't1', { id: 'b2', authorId: 'ben', body: 'From Ben' });
      deleteComment(doc, 't1', 't1-c1', T1);
    },
    (doc) => {
      resolveThread(doc, 't1', 'cam', T1);
      reopenThread(doc, 't1');
      replaceAnchor(doc, 't2', anchorOn(3, 8), null);
      start(doc, 't3');
    },
  ];
  const updates = changes.map((change) => {
    const doc = new Y.Doc();
    send(base, doc);
    change(doc);
    return Y.encodeStateAsUpdate(doc, Y.encodeStateVector(base));
  });
  const results = [
    [0, 1, 2],
    [2, 1, 0],
    [1, 0, 2],
    [2, 0, 1],
  ].map((order) => {
    const doc = new Y.Doc();
    send(base, doc);
    for (const index of order) Y.applyUpdate(doc, updates[index] ?? new Uint8Array());
    return readThreads(doc);
  });
  for (const result of results) expect(result).toEqual(results[0]);
  expect(results[0]?.map((t) => t.id)).toEqual(['t1', 't2', 't3']);
  expect(results[0]?.[0]?.comments).toHaveLength(3);
});

describe('reading', () => {
  it('lists threads oldest first', () => {
    const doc = new Y.Doc();
    const at = (id: string, time: Date) =>
      createThread(
        doc,
        { id, commentId: `${id}-c`, authorId: 'ana', body: 'Hi', anchor: ANCHOR, quote: 'q' },
        time,
      );
    at('b', T1);
    at('c', T0);
    at('a', T1);
    expect(readThreads(doc).map((t) => t.id)).toEqual(['c', 'a', 'b']);
  });

  it('skips what is malformed and never throws', () => {
    const doc = new Y.Doc();
    start(doc, 'good');
    const threads = threadsMap(doc);
    /** A thread with everything in place but `change`. */
    const broken = (id: string, change: Record<string, unknown>) => {
      const thread = new Y.Map<unknown>();
      const fields = {
        id,
        createdBy: 'eve',
        createdAt: T0.toISOString(),
        anchor: ANCHOR,
        quote: 'q',
        comments: new Y.Array(),
        ...change,
      };
      for (const [key, value] of Object.entries(fields)) thread.set(key, value);
      threads.set(id, thread);
      if (fields.comments instanceof Y.Array) {
        const comment = new Y.Map<unknown>(
          Object.entries({ id: 'c', authorId: 'eve', body: 'Hi', createdAt: T0.toISOString() }),
        );
        fields.comments.push([comment]);
      }
    };
    threads.set('text', 'not a thread');
    threads.set('empty', new Y.Map());
    broken('id', { id: 'another' });
    broken('author', { createdBy: 7 });
    broken('date', { createdAt: 'soon' });
    broken('quote', { quote: null });
    broken('numbers', { anchor: { from: 1, to: 2 } });
    broken('no-anchor', { anchor: 'here' });
    broken('bytes', { anchor: { from: new Uint8Array([255]), to: new Uint8Array([255]) } });
    broken('no-item', { anchor: { from: new Uint8Array([9, 9]), to: new Uint8Array([9, 9]) } });
    broken('plain', { comments: ['Hi'] });

    const list = (threads.get('good') as Y.Map<unknown>).get('comments') as Y.Array<unknown>;
    const comment = (change: Record<string, unknown>) =>
      new Y.Map<unknown>(
        Object.entries({
          id: 'x',
          authorId: 'eve',
          body: 'Hi',
          createdAt: T0.toISOString(),
          ...change,
        }),
      );
    list.push([
      'text',
      comment({ body: 7 }),
      comment({ authorId: null }),
      comment({ editedAt: 7 }),
      comment({ id: 'good-c1', body: 'Repeated' }),
      comment({ id: 'long', body: 'x'.repeat(10_500) }),
    ]);

    const thread = only(doc);
    expect(thread.id).toBe('good');
    expect(thread.comments.map((c) => c.id)).toEqual(['good-c1', 'long']);
    expect(thread.comments[1]?.body).toHaveLength(10_000);
  });

  test.each([
    ['shorter than the quote', 3],
    ['not a number', 'many'],
    ['a fraction', 20.5],
  ])('ignores a quote length that is %s', (_, length) => {
    const doc = new Y.Doc();
    start(doc);
    (threadsMap(doc).get('t1') as Y.Map<unknown>).set('quoteLength', length);
    expect(only(doc).quoteLength).toBe(9);
  });

  it('reads half a resolution as open', () => {
    const doc = new Y.Doc();
    start(doc);
    (threadsMap(doc).get('t1') as Y.Map<unknown>).set('resolvedAt', T1.toISOString());
    expect(only(doc).resolved).toBeNull();
  });
});

test('who may change what', () => {
  const doc = new Y.Doc();
  start(doc);
  addReply(doc, 't1', { id: 'c2', authorId: 'ben', body: 'Hi' });
  deleteComment(doc, 't1', 't1-c1');
  const thread = only(doc);
  const [deleted, reply] = thread.comments;
  if (deleted === undefined || reply === undefined) throw new Error('expected two comments');
  expect(mayChangeComment(reply, 'ben')).toBe(true);
  expect(mayChangeComment(reply, 'ana')).toBe(false);
  expect(mayChangeComment(deleted, 'ana')).toBe(false);
  expect(mayResolveThread(thread, { id: 'ana', isEditor: false })).toBe(true);
  expect(mayResolveThread(thread, { id: 'ben', isEditor: false })).toBe(false);
  expect(mayResolveThread(thread, { id: 'ben', isEditor: true })).toBe(true);
});
