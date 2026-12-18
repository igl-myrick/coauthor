import type { Placement, Thread } from '@coauthor/editor/comments';
import { expect, test } from 'vitest';
import { arrangeThreads } from './arrange-threads';

const thread = (id: string, createdAt: string, resolvedAt?: string): Thread => ({
  id,
  createdBy: 'ana',
  createdAt,
  anchor: [1, 0, 1],
  quote: id,
  quoteLength: id.length,
  resolved: resolvedAt === undefined ? null : { at: resolvedAt, by: 'ana' },
  comments: [],
});
const at = (from: number): Placement => ({ status: 'placed', from, to: from + 3 });
const ids = (threads: readonly Thread[]) => threads.map(({ id }) => id);

test('open threads in document order, then detached, then waiting', () => {
  const threads = [
    thread('b', '2026-12-01T00:00:00Z'),
    thread('a', '2026-12-02T00:00:00Z'),
    thread('c', '2026-12-03T00:00:00Z'),
    thread('d', '2026-12-04T00:00:00Z'),
  ];
  const placements = new Map<string, Placement>([
    ['b', at(10)],
    ['a', at(2)],
    ['c', { status: 'detached' }],
    ['d', { status: 'waiting' }],
  ]);
  const arranged = arrangeThreads({ threads, placements, contentError: false });
  expect(ids(arranged.open)).toEqual(['a', 'b']);
  expect(ids(arranged.detached)).toEqual(['c']);
  expect(ids(arranged.waiting)).toEqual(['d']);
  expect(arranged.resolved).toEqual([]);
});

test('threads at the same place keep the oldest first', () => {
  const threads = [thread('new', '2026-12-02T00:00:00Z'), thread('old', '2026-12-01T00:00:00Z')];
  const placements = new Map([
    ['new', at(4)],
    ['old', at(4)],
  ]);
  expect(ids(arrangeThreads({ threads, placements, contentError: false }).open)).toEqual([
    'old',
    'new',
  ]);
});

test('resolved threads are only under resolved, the most recently resolved first', () => {
  const threads = [
    thread('first', '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z'),
    thread('second', '2026-12-02T00:00:00Z', '2026-12-06T00:00:00Z'),
    thread('open', '2026-12-03T00:00:00Z'),
  ];
  const placements = new Map([
    ['first', at(1)],
    ['second', { status: 'detached' } as const],
    ['open', at(9)],
  ]);
  const arranged = arrangeThreads({ threads, placements, contentError: false });
  expect(ids(arranged.resolved)).toEqual(['second', 'first']);
  expect(ids(arranged.open)).toEqual(['open']);
  expect(arranged.detached).toEqual([]);
});

test('a thread not placed yet is waiting, never detached', () => {
  const arranged = arrangeThreads({
    threads: [thread('a', '2026-12-01T00:00:00Z')],
    placements: new Map(),
    contentError: false,
  });
  expect(ids(arranged.waiting)).toEqual(['a']);
  expect(arranged.detached).toEqual([]);
});

test('after a contentError every open thread is listed oldest first, none detached', () => {
  const threads = [
    thread('new', '2026-12-03T00:00:00Z'),
    thread('old', '2026-12-01T00:00:00Z'),
    thread('mid', '2026-12-02T00:00:00Z'),
  ];
  const placements = new Map<string, Placement>([
    ['new', at(1)],
    ['old', { status: 'detached' }],
    ['mid', { status: 'waiting' }],
  ]);
  const arranged = arrangeThreads({ threads, placements, contentError: true });
  expect(ids(arranged.open)).toEqual(['old', 'mid', 'new']);
  expect(arranged.detached).toEqual([]);
  expect(arranged.waiting).toEqual([]);
});
