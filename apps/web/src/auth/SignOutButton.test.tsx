import 'fake-indexeddb/auto';
import { bindUser, createDocument, signedInUserId, type LocalDatabase } from '@coauthor/sync';
import { uuidv7 } from '@coauthor/shared';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderApp, testDatabase } from '../test/render-app';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  await db.delete();
});

test('signs out, clears the device and shows sign-in', async () => {
  const { router, supabase } = renderApp(db, '/');

  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeDefined();
  expect(router.state.location.pathname).toBe('/sign-in');
  expect(await signedInUserId(db)).toBeUndefined();
  expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
});

test('refuses while changes are unsynced, and says how many', async () => {
  await createDocument(db, { title: 'Draft' });
  const { router, supabase } = renderApp(db, '/');

  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

  expect((await screen.findByRole('alert')).textContent).toBe(
    "1 change hasn't synced yet. You can sign out once it has.",
  );
  expect(router.state.location.pathname).toBe('/');
  expect(await db.documents.count()).toBe(1);
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});
