import { describe, expect, test } from 'vitest';
import type { ConnectionState } from '../content/connection-state';
import { leaveMayLoseEdits } from './leave-risk';

const connected = (
  overrides: Partial<{ readOnly: boolean; synced: boolean; unsyncedChanges: number }> = {},
): ConnectionState => ({
  kind: 'connected',
  readOnly: false,
  synced: true,
  unsyncedChanges: 0,
  ...overrides,
});

const notConnected: ConnectionState[] = [
  { kind: 'offline' },
  { kind: 'connecting' },
  { kind: 'waiting' },
  { kind: 'paused' },
  { kind: 'unavailable' },
  { kind: 'refused', reason: 'forbidden' },
];

describe('for an editor', () => {
  test('nothing at risk when connected, synced and with nothing unsynced', () => {
    expect(leaveMayLoseEdits('editor', connected())).toBe(false);
  });

  test('at risk with unsynced changes, or before the first sync', () => {
    expect(leaveMayLoseEdits('editor', connected({ unsyncedChanges: 2 }))).toBe(true);
    expect(leaveMayLoseEdits('editor', connected({ synced: false }))).toBe(true);
  });

  test('at risk in every state that is not connected', () => {
    for (const state of notConnected) expect(leaveMayLoseEdits('editor', state)).toBe(true);
  });

  test("at risk when the connection can't be seen", () => {
    expect(leaveMayLoseEdits('editor', null)).toBe(true);
  });

  test('a read-only connection with unsynced changes is at risk', () => {
    expect(
      leaveMayLoseEdits('editor', connected({ readOnly: true, synced: true, unsyncedChanges: 3 })),
    ).toBe(true);
  });
});

test('viewers and commenters never are', () => {
  for (const role of ['viewer', 'commenter'] as const) {
    for (const state of [null, connected({ unsyncedChanges: 5 }), ...notConnected]) {
      expect(leaveMayLoseEdits(role, state)).toBe(false);
    }
  }
});
