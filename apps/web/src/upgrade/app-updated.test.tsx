import 'fake-indexeddb/auto';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { nextVersion, openNative } from '../test/open-native';
import { renderApp, testDatabase } from '../test/render-app';

const HEADING = { level: 1, name: 'coauthor has been updated' };

let db: LocalDatabase;
let newer: IDBDatabase | undefined;

beforeEach(async () => {
  db = testDatabase();
  newer = undefined;
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  newer?.close();
  await db.delete();
});

async function upgrade() {
  await act(async () => {
    newer = await openNative(db.name, nextVersion(db));
  });
}

test('an upgrade replaces the whole screen', async () => {
  const { onReload } = renderApp(db, '/');
  await screen.findByRole('navigation', { name: 'Main' });

  await upgrade();

  const heading = await screen.findByRole('heading', HEADING);
  expect(document.activeElement).toBe(heading);
  expect(
    screen.getByText('Reload this tab to keep working. Your saved changes are kept.'),
  ).toBeDefined();
  expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  expect(onReload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(onReload).toHaveBeenCalledTimes(1);
});

test('it replaces an open dialog too', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  act(() => {
    uiStore.getState().openShare(id);
  });
  await screen.findByRole('dialog', { name: 'Share "Notes"' });

  await upgrade();

  const heading = await screen.findByRole('heading', HEADING);
  expect(document.activeElement).toBe(heading);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('an app loaded after the upgrade shows it at once', async () => {
  db.close();
  (await openNative(db.name, nextVersion(db))).close();
  // The old app, loaded again: a new connection to the same database.
  db = testDatabase(db.name);

  renderApp(db, '/');

  const heading = await screen.findByRole('heading', HEADING);
  expect(document.activeElement).toBe(heading);
  expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
});
