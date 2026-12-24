import 'fake-indexeddb/auto';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { uuidv7 } from '@coauthor/shared';
import type { Session } from '@supabase/supabase-js';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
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

test('a session that came back but could not open the app ends the wait with the reason', async () => {
  const supabase = fakeSupabase();
  supabase.auth.getSession.mockResolvedValue({
    data: { session: { user: { id: uuidv7() } } as Session },
    error: null,
  });
  const { signInProblems } = renderApp(db, '/sign-in?code=abc', supabase);
  expect(await screen.findByText('Signing you in…')).toBeDefined();

  act(() => {
    signInProblems.setState({ problem: { kind: 'failed' } });
  });

  expect((await screen.findByRole('alert')).textContent).toContain(
    "Sign-in didn't finish. Try again.",
  );
  expect(screen.queryByText('Signing you in…')).toBeNull();
  expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDefined();
});

test('starting another sign-in clears the last problem', async () => {
  const { signInProblems } = renderApp(db, '/sign-in');
  act(() => {
    signInProblems.setState({ problem: { kind: 'failed' } });
  });
  await screen.findByRole('alert');

  fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));

  expect(signInProblems.getState().problem).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each([
  [1, '1 document'],
  [2, '2 documents'],
])(
  "a refused switch shows on the signed-in user's screen, and can be dismissed (%i)",
  async (count, documents) => {
    await bindUser(db, uuidv7());
    const { signInProblems } = renderApp(db, '/');
    await screen.findByRole('button', { name: /, Account$/ });

    act(() => {
      signInProblems.setState({ problem: { kind: 'unsynced-changes', count } });
    });

    expect((await screen.findByRole('alert')).textContent).toContain(
      `The other account wasn't signed in: ${documents} from the account already on this device may have changes that haven't uploaded. Sign out of that account first.`,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

const TO_DOCUMENTS = 'Sign in to open your documents.';
const TO_SHARED = 'Sign in to open the shared document.';

test('says what signing in opens', async () => {
  renderApp(db, '/sign-in');
  expect(await screen.findByText(TO_DOCUMENTS)).toBeDefined();
  expect(screen.queryByText(TO_SHARED)).toBeNull();
});

test('says so when signing in opens a shared document', async () => {
  const { router, waitingLink } = renderApp(db, '/');
  waitingLink.keep('token');
  await act(() => router.navigate({ to: '/sign-in' }));
  expect(await screen.findByText(TO_SHARED)).toBeDefined();
  expect(screen.queryByText(TO_DOCUMENTS)).toBeNull();
});

test.each([
  ['/share', 'token'],
  ['/', null],
])('signing in goes to %s when the waiting link is %s', async (path, token) => {
  const { router, waitingLink, sessionStatus } = renderApp(db, '/sign-in');
  await screen.findByText(TO_DOCUMENTS);
  if (token !== null) waitingLink.keep(token);

  // What the app does once a session is the device's (main.tsx).
  await bindUser(db, uuidv7());
  await act(async () => {
    sessionStatus.setState({ hasSession: true });
    await router.invalidate();
  });

  expect(router.state.location.pathname).toBe(path);
});

test('Google asks which account to use only when that was wanted', async () => {
  const { supabase, waitingLink } = renderApp(db, '/sign-in');
  waitingLink.keep('token');
  fireEvent.click(await screen.findByRole('button', { name: 'Continue with Google' }));
  const redirectTo = `${window.location.origin}/sign-in`;
  expect(supabase.auth.signInWithOAuth).toHaveBeenLastCalledWith({
    provider: 'google',
    options: { redirectTo },
  });
});

test.each([
  ['Google', 'google', { queryParams: { prompt: 'select_account' } }],
  ['GitHub', 'github', {}],
])(
  'after asking to use another account, %s is told if it can be',
  async (label, provider, extra) => {
    const { supabase, waitingLink } = renderApp(db, '/sign-in');
    waitingLink.askForAccount();
    fireEvent.click(await screen.findByRole('button', { name: `Continue with ${label}` }));
    expect(supabase.auth.signInWithOAuth).toHaveBeenLastCalledWith({
      provider,
      options: { redirectTo: `${window.location.origin}/sign-in`, ...extra },
    });
  },
);

test('a sign-in that fails keeps the waiting link', async () => {
  const { supabase, waitingLink } = renderApp(db, '/sign-in');
  waitingLink.keep('token');
  supabase.auth.signInWithOAuth.mockResolvedValueOnce({ data: {}, error: new Error('offline') });
  fireEvent.click(await screen.findByRole('button', { name: 'Continue with Google' }));
  await screen.findByRole('alert');
  expect(waitingLink.read()).toBe('token');
});
