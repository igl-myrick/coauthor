import 'fake-indexeddb/auto';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { uuidv7 } from '@coauthor/shared';
import { screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderApp, testDatabase } from './test/render-app';

let db: LocalDatabase;

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  await db.delete();
});

test('a signed-out device is sent from / to sign-in', async () => {
  const { router } = renderApp(db, '/');

  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeDefined();
  expect(router.state.location.pathname).toBe('/sign-in');
});

test('a signed-in device opens the placeholder home at /', async () => {
  await bindUser(db, uuidv7());

  renderApp(db, '/');

  expect(await screen.findByRole('heading', { level: 1, name: 'coauthor' })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeDefined();
});

test('a signed-in device is sent from sign-in to home', async () => {
  await bindUser(db, uuidv7());

  const { router } = renderApp(db, '/sign-in');

  expect(await screen.findByRole('button', { name: 'Sign out' })).toBeDefined();
  expect(router.state.location.pathname).toBe('/');
});
