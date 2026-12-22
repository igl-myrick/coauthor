import type { Comment, Thread } from '@coauthor/editor/comments';
import type { Role, Uuid } from '@coauthor/shared';
import { expect, test } from 'vitest';
import { commentRights } from './comment-rights';

const me = '00000000-0000-7000-8000-000000000001' as Uuid;
const other = '00000000-0000-7000-8000-000000000002' as Uuid;
const rights = (role: Role | null, write = true) => commentRights({ role, userId: me, write });
const threadBy = (createdBy: string): Thread => ({
  id: 't',
  createdBy,
  createdAt: '2026-12-01T00:00:00Z',
  anchor: [1, 0, 1],
  quote: 'q',
  quoteLength: 1,
  resolved: null,
  comments: [],
});
const commentBy = (authorId: string, deleted = false): Comment => ({
  id: 'c',
  authorId,
  body: deleted ? '' : 'hi',
  createdAt: '2026-12-01T00:00:00Z',
  editedAt: null,
  deleted,
});

test('a writer resolves their own thread; editors and the owner resolve any', () => {
  expect(rights('commenter').mayResolve(threadBy(me))).toBe(true);
  expect(rights('commenter').mayResolve(threadBy(other))).toBe(false);
  expect(rights('editor').mayResolve(threadBy(other))).toBe(true);
  expect(rights('owner').mayResolve(threadBy(other))).toBe(true);
  expect(rights('viewer', false).mayResolve(threadBy(me))).toBe(false);
  expect(rights('owner', false).mayResolve(threadBy(me))).toBe(false);
});

test('only their own comments, not deleted, and only while they may write', () => {
  expect(rights('commenter').mayChange(commentBy(me))).toBe(true);
  expect(rights('commenter').mayChange(commentBy(me, true))).toBe(false);
  expect(rights('owner').mayChange(commentBy(other))).toBe(false);
  expect(rights('commenter', false).mayChange(commentBy(me))).toBe(false);
});
