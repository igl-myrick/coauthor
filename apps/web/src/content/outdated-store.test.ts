import { expect, test } from 'vitest';
import { OUTDATED_STORAGE_KEY, createOutdatedStore, parseOutdatedMessage } from './outdated-store';

test('the app is not outdated until the server says so', () => {
  const store = createOutdatedStore({ schemaVersion: 1 });
  expect(store.isOutdated()).toBe(false);
  expect(store.getState().serverVersion).toBeNull();
});

test('a newer server version makes the app outdated; the same version does not', () => {
  const same = createOutdatedStore({ schemaVersion: 1 });
  same.report(1);
  expect(same.isOutdated()).toBe(false);

  localStorage.clear();
  const newer = createOutdatedStore({ schemaVersion: 1 });
  newer.report(2);
  expect(newer.isOutdated()).toBe(true);
});

test('the stored version never goes down', () => {
  const store = createOutdatedStore({ schemaVersion: 1 });
  store.report(3);
  store.report(1);
  expect(store.getState().serverVersion).toBe(3);
});

test('outdated survives a restart, and an updated app is no longer outdated', () => {
  createOutdatedStore({ schemaVersion: 1 }).report(2);
  expect(createOutdatedStore({ schemaVersion: 1 }).isOutdated()).toBe(true);
  // The updated app knows version 2: nothing to clean up.
  expect(createOutdatedStore({ schemaVersion: 2 }).isOutdated()).toBe(false);
});

test('another tab learning it is outdated reaches this one', () => {
  const store = createOutdatedStore({ schemaVersion: 1 });
  // Another tab writes the key; the browser tells this tab with a storage event.
  createOutdatedStore({ schemaVersion: 1 }).report(2);
  window.dispatchEvent(new StorageEvent('storage', { key: OUTDATED_STORAGE_KEY }));
  expect(store.isOutdated()).toBe(true);
});

test('stored data that makes no sense is ignored', () => {
  localStorage.setItem(
    OUTDATED_STORAGE_KEY,
    JSON.stringify({ state: { serverVersion: 'lots' }, version: 0 }),
  );
  expect(createOutdatedStore({ schemaVersion: 1 }).isOutdated()).toBe(false);
});

test('only a well-formed outdated message gives a version', () => {
  expect(parseOutdatedMessage('nope')).toBeNull();
  expect(parseOutdatedMessage('{"type":"other","serverVersion":2}')).toBeNull();
  expect(parseOutdatedMessage('{"type":"outdated_schema","serverVersion":"2"}')).toBeNull();
  expect(parseOutdatedMessage('{"type":"outdated_schema","serverVersion":1.5}')).toBeNull();
  expect(parseOutdatedMessage('{"type":"outdated_schema","serverVersion":0}')).toBeNull();
  expect(parseOutdatedMessage('null')).toBeNull();
  expect(parseOutdatedMessage('{"type":"outdated_schema","serverVersion":2}')).toBe(2);
});
