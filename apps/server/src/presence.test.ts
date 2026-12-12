import type { DocumentKind, Uuid } from '@coauthor/shared';
import { describe, expect, it } from 'vitest';
import { checkPresence } from './presence';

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
});
