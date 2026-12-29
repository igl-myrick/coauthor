import { expect, test } from 'vitest';
import { syncWords } from './sync-words';

test.each([
  ['offline', 2, 'Offline · 2 documents waiting', 'warning'],
  ['offline', 1, 'Offline · 1 document waiting', 'warning'],
  ['offline', 0, 'Offline · changes saved on this device', 'warning'],
  ['not-syncing', 2, 'Not syncing · 2 documents waiting', 'warning'],
  ['not-syncing', 0, 'Not syncing', 'warning'],
  ['unreachable', 2, "Can't reach the server · 2 documents waiting", 'warning'],
  ['unreachable', 0, "Can't reach the server", 'warning'],
  ['waiting', 2, '2 documents waiting', 'warning'],
  ['syncing', 0, 'Syncing…', 'syncing'],
  ['synced', 0, 'All changes synced', 'success'],
  ['own-synced', 0, 'Your changes are synced', 'success'],
] as const)('syncWords: %s with %i counted → "%s"', (kind, count, text, tone) => {
  expect(syncWords(kind, count)).toEqual({ text, tone });
});
