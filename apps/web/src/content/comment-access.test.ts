import type { Role } from '@coauthor/shared';
import { expect, test } from 'vitest';
import { mayWriteComments } from './comment-access';
import type { ConnectionState } from './connection-state';

const connected = (readOnly: boolean): ConnectionState => ({
  kind: 'connected',
  readOnly,
  synced: true,
  unsyncedChanges: 0,
});
const now = { role: 'commenter' as Role | null, trashed: false, loaded: true };

test.each<[Role | null, boolean]>([
  ['owner', true],
  ['editor', true],
  ['commenter', true],
  ['viewer', false],
  [null, false],
])('as %s: %s', (role, may) => {
  expect(mayWriteComments({ ...now, role, connection: connected(false) })).toBe(may);
});

test('not in Trash, nor before the comments have loaded', () => {
  const connection = connected(false);
  expect(mayWriteComments({ ...now, role: 'owner', trashed: true, connection })).toBe(false);
  expect(mayWriteComments({ ...now, loaded: false, connection })).toBe(false);
});

test('not once the server says read-only or no', () => {
  expect(mayWriteComments({ ...now, connection: connected(true) })).toBe(false);
  expect(mayWriteComments({ ...now, connection: { kind: 'refused', reason: 'forbidden' } })).toBe(
    false,
  );
});

test.each(['waiting', 'paused', 'connecting', 'offline', 'unavailable'] as const)(
  'while %s the local role decides',
  (kind) => {
    expect(mayWriteComments({ ...now, connection: { kind } })).toBe(true);
    expect(mayWriteComments({ ...now, role: 'viewer', connection: { kind } })).toBe(false);
  },
);
