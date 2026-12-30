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
  const { router, sessionStatus, syncStatus } = renderApp(db, '/');
  await screen.findByRole('button', { name: /, Account$/ });
  expect(screen.queryByText(/Your sign-in has ended/)).toBeNull();

  act(() => {
    sessionStatus.setState({ hasSession: false });
    syncStatus.set('signed-out');
  });
  expect((await screen.findByText(/Your sign-in has ended/)).textContent).toBe(
    "Your sign-in has ended, so changes aren't syncing. They're kept on this device.",
  );
  fireEvent.click(screen.getByRole('link', { name: 'Sign in again' }));

  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeDefined();
  expect(router.state.location.pathname).toBe('/sign-in');
});

/** The `Y.Doc` an editor is bound to, from its Collaboration extension. */
function collaborationDoc(element: HTMLElement): unknown {
  const { editor } = element as HTMLElement & { editor: Editor };
  const collaboration = editor.extensionManager.extensions.find(
    (extension) => extension.name === 'collaboration',
  );
  return (collaboration?.options as { document?: unknown } | undefined)?.document;
}

// Review focus 2 of the editor-live plan: the screen's lease keeps the document open through
// the stopped sign-out. It is never released, and the editor stays bound to the lease's doc.
test('a sign-out the user cancels leaves the open document editable, with its text', async () => {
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
  expect(content.calls).toEqual([`acquire:${id}`]);
  content.calls.length = 0;

  fireEvent.click(screen.getByRole('button', { name: /, Account$/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));

  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  // Nothing pauses before the user confirms.
  expect(content.calls).toEqual([]);
  const after = screen.getByRole('textbox', { name: 'Plan' });
  expect(after.textContent).toBe('Keep this');
  expect(after.getAttribute('contenteditable')).toBe('true');
  // A second lease shares the held entry: its doc is the editor's, and still open.
  const lease = content.manager.acquire(id, userId);
  expect(collaborationDoc(after)).toBe(lease.session.doc);
  expect(lease.session.doc.isDestroyed).toBe(false);
  lease.release();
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
