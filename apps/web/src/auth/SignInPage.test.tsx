import 'fake-indexeddb/auto';
import type { LocalDatabase } from '@coauthor/sync';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderApp, testDatabase } from '../test/render-app';

let db: LocalDatabase;

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  await db.delete();
});

test.each([
  ['Google', 'google'],
  ['GitHub', 'github'],
])('Continue with %s starts OAuth, returning to sign-in', async (label, provider) => {
  const { supabase } = renderApp(db, '/sign-in');

  fireEvent.click(await screen.findByRole('button', { name: `Continue with ${label}` }));

  expect(supabase.auth.signInWithOAuth).toHaveBeenCalledWith({
    provider,
    options: { redirectTo: `${window.location.origin}/sign-in` },
  });
});

test('says so when OAuth cannot start', async () => {
  const { supabase } = renderApp(db, '/sign-in');
  supabase.auth.signInWithOAuth.mockResolvedValueOnce({ data: {}, error: new Error('offline') });

  fireEvent.click(await screen.findByRole('button', { name: 'Continue with GitHub' }));

  expect((await screen.findByRole('alert')).textContent).toBe(
    "Couldn't start signing in with GitHub. Check your connection and try again.",
  );
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Continue with GitHub' }).disabled,
  ).toBe(false);
});

test("shows the provider's error when sign-in didn't finish", async () => {
  renderApp(db, '/sign-in?error=access_denied&error_description=The+user+denied+access');

  expect((await screen.findByRole('alert')).textContent).toBe(
    "Sign-in didn't finish: The user denied access",
  );
});

test('back from the provider with a code, shows progress, then an error if no session came', async () => {
  renderApp(db, '/sign-in?code=abc');

  expect(await screen.findByText("Sign-in didn't finish. Try again.")).toBeDefined();
});

test('the development build offers email sign-in', async () => {
  const { supabase } = renderApp(db, '/sign-in');

  fireEvent.change(await screen.findByLabelText('Email'), {
    target: { value: 'sam@example.com' },
  });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'local-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with email' }));

  expect(supabase.auth.signInWithPassword).toHaveBeenCalledWith({
    email: 'sam@example.com',
    password: 'local-only',
  });
});
