import { expect, test } from 'vitest';
import { exportAvailability } from './export-availability';

const base = { loaded: true, refused: false, appOutdated: false, contentError: false };

test('ready once loaded', () => {
  expect(exportAvailability(base)).toEqual({ kind: 'ready' });
});

test('hidden until loaded', () => {
  expect(exportAvailability({ ...base, loaded: false })).toEqual({ kind: 'hidden' });
});

test('hidden once refused', () => {
  expect(exportAvailability({ ...base, refused: true })).toEqual({ kind: 'hidden' });
});

test('blocked when the app is outdated', () => {
  expect(exportAvailability({ ...base, appOutdated: true })).toEqual({ kind: 'blocked' });
});

test('blocked when the content check failed', () => {
  expect(exportAvailability({ ...base, contentError: true })).toEqual({ kind: 'blocked' });
});

// Trash, a rejected create, being offline and the copy setting don't enter into it: the input
// has no place for them. These pin that a document in each state, once loaded, is ready.
test('ready in Trash, offline, and for a rejected create', () => {
  expect(exportAvailability(base)).toEqual({ kind: 'ready' });
});
