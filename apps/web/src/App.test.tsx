import 'fake-indexeddb/auto';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { uuidv7 } from '@coauthor/shared';
import type { Editor } from '@tiptap/react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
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

test('a signed-in device opens the app shell at /', async () => {
  await bindUser(db, uuidv7());

  renderApp(db, '/');

  expect(await screen.findByRole('heading', { level: 1, name: 'All documents' })).toBeDefined();
  expect(screen.getByRole('navigation', { name: 'Main' })).toBeDefined();
});

test('a signed-in device is sent from sign-in to home', async () => {
  await bindUser(db, uuidv7());

  const { router } = renderApp(db, '/sign-in');

  expect(await screen.findByRole('button', { name: /, Account$/ })).toBeDefined();
  expect(router.state.location.pathname).toBe('/');
});

test('a signed-in user whose session ended is told, and can sign in again', async () => {
  await bindUser(db, uuidv7());
  const { router, sessionStatus } = renderApp(db, '/');
  await screen.findByRole('button', { name: /, Account$/ });
  expect(screen.queryByText(/Your sign-in has ended/)).toBeNull();

  act(() => {
    sessionStatus.setState({ hasSession: false });
  });
  expect((await screen.findByText(/Your sign-in has ended/)).textContent).toBe(
    "Your sign-in has ended, so changes aren't syncing. They're kept on this device.",
  );
  fireEvent.click(screen.getByRole('link', { name: 'Sign in again' }));

  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeDefined();
  expect(router.state.location.pathname).toBe('/sign-in');
});

// Review focus 2 of the editor-live plan. The editor still runs on its own content session
// here, so the manager's part is checked through the fake's calls; Task 7 extends this once
// the document screen borrows its content from the manager.
test('a sign-out stopped by an unsynced change leaves the open document editable, with its text', async () => {
  const userId = uuidv7();
  await bindUser(db, userId);
  const id = await createDocument(db, { title: 'Plan' });
  const { content } = renderApp(db, `/documents/${id}`);
  const area = await screen.findByRole('textbox', { name: 'Plan' });
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });
  act(() => {
    (area as HTMLElement & { editor: Editor }).editor.commands.insertContent('Keep this');
  });
  content.calls.length = 0;

  fireEvent.click(screen.getByRole('button', { name: /, Account$/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));

  expect((await screen.findByRole('alert')).textContent).toBe(
    "1 change hasn't synced yet. You can sign out once it has.",
  );
  expect(content.calls).toEqual(['pause', `resume:${userId}`]);
  const after = screen.getByRole('textbox', { name: 'Plan' });
  expect(after.textContent).toBe('Keep this');
  expect(after.getAttribute('contenteditable')).toBe('true');
});

test('back from the provider, a signed-in user stays on sign-in until the session is theirs', async () => {
  await bindUser(db, uuidv7());
  const { router, sessionStatus } = renderApp(db, '/sign-in?code=abc');
  expect(await screen.findByText('Signing you in…')).toBeDefined();
  expect(router.state.location.pathname).toBe('/sign-in');

  sessionStatus.setState({ hasSession: true });
  await act(() => router.invalidate());

  expect(await screen.findByRole('button', { name: /, Account$/ })).toBeDefined();
  expect(router.state.location.pathname).toBe('/');
});
