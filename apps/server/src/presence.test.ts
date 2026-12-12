import { CONTENT_FIELD } from '@coauthor/editor';
import type { DocumentKind, Uuid } from '@coauthor/shared';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CONTENT_ROOT_NAME, checkPresence } from './presence';

const alice: Uuid = '018f0000-0000-7000-8000-00000000000a';
const bob: Uuid = '018f0000-0000-7000-8000-00000000000b';

const C = {
  anchor: { type: { client: 1, clock: 2 }, assoc: 0 },
  head: { type: { client: 1, clock: 5 }, assoc: 0 },
};

/** Runs the check as alice on one update and returns what is left of it. */
function run(
  states: Record<number, Record<string, unknown>>,
  removed: number[] = [],
  opts: { kind?: DocumentKind; owners?: Record<number, Uuid> } = {},
) {
  const update = {
    userId: alice,
    kind: opts.kind ?? 'content',
    states: new Map(Object.entries(states).map(([id, s]) => [Number(id), s])),
    removedClients: new Set(removed),
    ownerOf: (clientId: number) => opts.owners?.[clientId] ?? null,
  };
  checkPresence(update);
  return { states: update.states, removed: update.removedClients };
}

describe('checkPresence', () => {
  it('stamps a state with no user', () => {
    expect(run({ 7: { cursor: C } }).states.get(7)).toStrictEqual({
      user: { id: alice },
      cursor: C,
    });
  });

  it('replaces a claimed user and drops other fields', () => {
    const { states } = run({
      7: {
        user: { id: bob, name: 'Bob', color: '#ff0000' },
        cursor: C,
        lastSelection: { x: 1 },
        extra: 'x',
      },
    });
    expect(states.get(7)).toStrictEqual({ user: { id: alice }, cursor: C });
  });

  it('keeps a null cursor', () => {
    expect(run({ 7: { cursor: null } }).states.get(7)).toStrictEqual({
      user: { id: alice },
      cursor: null,
    });
    expect(run({ 7: {} }).states.get(7)).toStrictEqual({ user: { id: alice }, cursor: null });
  });

  it.each([
    ['a string', 'x'],
    ['a number', 3],
    ['an array', []],
    ['no head', { anchor: C.anchor }],
    ['an array position', { anchor: [], head: C.head }],
    ['a null position', { anchor: null, head: C.head }],
    ['an oversized position', { anchor: { pad: 'a'.repeat(1100) }, head: C.head }],
  ])('cleans a malformed cursor to null: %s', (_, cursor) => {
    expect(run({ 7: { cursor } }).states.get(7)).toStrictEqual({
      user: { id: alice },
      cursor: null,
    });
  });

  it.each([
    ['a type ID without a clock', { type: { client: 1 } }],
    ['an item ID without a clock', { item: { client: 1 } }],
    ['a non-numeric clock', { type: { client: 1, clock: 'a' } }],
    ['a negative clock', { item: { client: 1, clock: -1 } }],
    ['a fractional client', { item: { client: 1.5, clock: 0 } }],
    ['another root type', { tname: 'evil' }],
    ['an unknown key', { item: { client: 1, clock: 0 }, extra: 1 }],
    ['a non-integer assoc', { item: { client: 1, clock: 0 }, assoc: 'x' }],
    ['nothing to locate', { assoc: 0 }],
  ])('cleans a position Yjs cannot read to null: %s', (_, position) => {
    expect(run({ 7: { cursor: { anchor: position, head: C.head } } }).states.get(7)).toStrictEqual({
      user: { id: alice },
      cursor: null,
    });
  });

  it('keeps every position Yjs writes for the content fragment, end included', () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(CONTENT_FIELD);
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText('hi')]);
    fragment.insert(0, [paragraph, new Y.XmlElement('paragraph')]);
    for (let index = 0; index <= fragment.length; index++) {
      const position = Y.relativePositionToJSON(
        Y.createRelativePositionFromTypeIndex(fragment, index, index === fragment.length ? -1 : 0),
      ) as Record<string, unknown>;
      const cursor = { anchor: position, head: position };
      expect(run({ 7: { cursor } }).states.get(7)).toStrictEqual({ user: { id: alice }, cursor });
    }
  });

  it("the content root name matches the editor's content field", () => {
    expect(CONTENT_ROOT_NAME).toBe(CONTENT_FIELD);
  });

  it("drops a state for another user's client ID", () => {
    expect(run({ 7: { cursor: C } }, [], { owners: { 7: bob } }).states.has(7)).toBe(false);
  });

  it("allows the same user's client ID", () => {
    expect(run({ 7: { cursor: C } }, [], { owners: { 7: alice } }).states.get(7)).toStrictEqual({
      user: { id: alice },
      cursor: C,
    });
  });

  it('allows an unowned client ID', () => {
    expect(run({ 7: { cursor: C } }).states.has(7)).toBe(true);
  });

  it('judges each client in one update separately', () => {
    const { states } = run({ 7: { cursor: C }, 8: { cursor: C } }, [], { owners: { 8: bob } });
    expect([...states.keys()]).toEqual([7]);
  });

  it("drops a removal of another user's client ID, keeps the same user's and unowned ones", () => {
    const { removed } = run({}, [7, 8, 9], { owners: { 7: bob, 8: alice } });
    expect([...removed].sort()).toEqual([8, 9]);
  });

  it('drops everything on the comments document', () => {
    const { states, removed } = run({ 7: { cursor: C } }, [8], {
      kind: 'comments',
      owners: { 8: alice },
    });
    expect(states.size).toBe(0);
    expect(removed.size).toBe(0);
  });

  // What yCursorPlugin really publishes: Y.RelativePosition objects, which serialize with
  // null fields (found by the two-browser test, task 4.1b).
  it('keeps a cursor as the cursor plugin sends it, without its null fields', () => {
    const doc = new Y.Doc();
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText('hello')]);
    doc.getXmlFragment(CONTENT_FIELD).insert(0, [paragraph]);
    const text = paragraph.get(0) as Y.XmlText;
    const sent = JSON.parse(
      JSON.stringify({
        anchor: Y.createRelativePositionFromTypeIndex(text, 1),
        head: Y.createRelativePositionFromTypeIndex(text, 3),
      }),
    ) as { anchor: Record<string, unknown>; head: Record<string, unknown> };
    expect(sent.anchor).toHaveProperty('tname', null);

    const cursor = run({ 7: { cursor: sent } }).states.get(7)?.cursor;
    const json = (index: number): unknown =>
      JSON.parse(
        JSON.stringify(
          Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index)),
        ),
      );
    expect(cursor).toStrictEqual({ anchor: json(1), head: json(3) });
  });

  it('keeps a root-level position sent with null fields', () => {
    const at = { type: null, tname: CONTENT_ROOT_NAME, item: null, assoc: 0 };
    expect(run({ 7: { cursor: { anchor: at, head: at } } }).states.get(7)?.cursor).toStrictEqual({
      anchor: { tname: CONTENT_ROOT_NAME, assoc: 0 },
      head: { tname: CONTENT_ROOT_NAME, assoc: 0 },
    });
  });

  it('still refuses a position that is null everywhere', () => {
    const nowhere = { type: null, tname: null, item: null, assoc: 0 };
    expect(
      run({ 7: { cursor: { anchor: nowhere, head: nowhere } } }).states.get(7)?.cursor,
    ).toBeNull();
  });
});
