import type { Comment, Thread } from '@coauthor/editor/comments';
import type { Role, Uuid } from '@coauthor/shared';
import { expect, test } from 'vitest';
import type { ConnectionState } from '../content/connection-state';
import { commentRights } from './comment-rights';

const me = '00000000-0000-7000-8000-000000000001' as Uuid;
const other = '00000000-0000-7000-8000-000000000002' as Uuid;
const connected = (readOnly = false): ConnectionState => ({
  kind: 'connected',
  readOnly,
  synced: true,
  unsyncedChanges: 0,
});
const rights = (
  role: Role | null,
  patch: { trashed?: boolean; status?: 'loading' | 'loaded' | 'failed'; readOnly?: boolean } = {},
) =>
  commentRights({
    role,
    trashed: patch.trashed ?? false,
    userId: me,
    comments: { status: patch.status ?? 'loaded', connection: connected(patch.readOnly) },
  });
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

test.each<[Role, boolean]>([
  ['viewer', false],
  ['commenter', true],
  ['editor', true],
  ['owner', true],
])('a %s may write: %s', (role, write) => {
  expect(rights(role).write).toBe(write);
});

test('nobody writes in a trashed document', () => {
  expect(rights('owner', { trashed: true }).write).toBe(false);
});

test('nobody writes before the comments load, or when they failed', () => {
  expect(rights('owner', { status: 'loading' }).write).toBe(false);
  expect(rights('owner', { status: 'failed' }).write).toBe(false);
});

test("the server's read-only answer about comments means no writing", () => {
  expect(rights('editor', { readOnly: true }).write).toBe(false);
});

test('a writer resolves their own thread; editors and the owner resolve any', () => {
  expect(rights('commenter').mayResolve(threadBy(me))).toBe(true);
  expect(rights('commenter').mayResolve(threadBy(other))).toBe(false);
  expect(rights('editor').mayResolve(threadBy(other))).toBe(true);
  expect(rights('owner').mayResolve(threadBy(other))).toBe(true);
  expect(rights('viewer').mayResolve(threadBy(me))).toBe(false);
  expect(rights('owner', { trashed: true }).mayResolve(threadBy(me))).toBe(false);
});

test('only their own comments, not deleted, and only while they may write', () => {
  expect(rights('commenter').mayChange(commentBy(me))).toBe(true);
  expect(rights('commenter').mayChange(commentBy(me, true))).toBe(false);
  expect(rights('owner').mayChange(commentBy(other))).toBe(false);
  expect(rights('commenter', { readOnly: true }).mayChange(commentBy(me))).toBe(false);
});
