import { describe, expect, test } from 'vitest';
import type { ConnectionState } from '../content/connection-state';
import { copyAvailability } from './copy-availability';

const SYNCED: ConnectionState = {
  kind: 'connected',
  readOnly: true,
  synced: true,
  unsyncedChanges: 0,
};
const READY = {
  trashed: false,
  createRejected: false,
  appOutdated: false,
  contentError: false,
  online: true,
  connection: SYNCED,
  allowCopies: true,
  role: 'viewer' as const,
  loaded: true,
  copying: false,
};
const UPDATE = { kind: 'blocked', reason: 'Update the app to make a copy' };
const ONLINE = { kind: 'blocked', reason: 'You need to be online to make a copy' };
const OFF = { kind: 'blocked', reason: 'The owner has turned off copying' };

describe('copyAvailability', () => {
  test.each([
    ['ready', {}, { kind: 'ready' }],
    ['hidden while trashed', { trashed: true }, { kind: 'hidden' }],
    ['hidden for a rejected create', { createRejected: true }, { kind: 'hidden' }],
    ['outdated app', { appOutdated: true }, UPDATE],
    ['content check failed', { contentError: true }, UPDATE],
    ['outdated before offline', { appOutdated: true, online: false }, UPDATE],
    ['offline', { online: false }, ONLINE],
    ['not connected', { connection: { kind: 'connecting' } }, ONLINE],
    ['connected, not synced', { connection: { ...SYNCED, synced: false } }, ONLINE],
    ['offline before copies off', { online: false, allowCopies: false }, ONLINE],
    ['copies off for a viewer', { allowCopies: false }, OFF],
    ['copies off for an editor', { allowCopies: false, role: 'editor' }, OFF],
    ['copies off, but the owner', { allowCopies: false, role: 'owner' }, { kind: 'ready' }],
    ['copying', { copying: true }, { kind: 'busy' }],
    ['hidden until the content has loaded', { loaded: false }, { kind: 'hidden' }],
    [
      'hidden once the server has refused',
      { connection: { kind: 'refused', reason: 'forbidden' } },
      { kind: 'hidden' },
    ],
    [
      'no session',
      { connection: { kind: 'paused' } },
      { kind: 'blocked', reason: 'Sign in again to make a copy' },
    ],
  ] as const)('%s', (_name, overrides, expected) => {
    expect(copyAvailability({ ...READY, ...overrides })).toEqual(expected);
  });
});
