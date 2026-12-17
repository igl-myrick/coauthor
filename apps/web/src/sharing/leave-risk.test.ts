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

/** Every state in which something may not have reached the server. */
const unsure: (ConnectionState | null)[] = [
  connected({ unsyncedChanges: 2 }),
  connected({ synced: false }),
  connected({ readOnly: true, unsyncedChanges: 3 }),
  // The connection can't be seen.
  null,
  ...notConnected,
];

describe('for an editor', () => {
  test('nothing is at risk when both docs are in', () => {
    expect(leaveMayLoseEdits('editor', connected(), connected())).toBe(false);
  });

  test('something may be while either doc may not be in', () => {
    for (const state of unsure) {
      expect(leaveMayLoseEdits('editor', state, connected())).toBe(true);
      expect(leaveMayLoseEdits('editor', connected(), state)).toBe(true);
    }
  });
});

describe('for a commenter', () => {
  test('only comments count', () => {
    for (const state of unsure) {
      expect(leaveMayLoseEdits('commenter', state, connected())).toBe(false);
      expect(leaveMayLoseEdits('commenter', connected({ readOnly: true }), state)).toBe(true);
    }
  });
});

test('a viewer never has anything to lose', () => {
  for (const state of unsure) expect(leaveMayLoseEdits('viewer', state, state)).toBe(false);
});
