import 'fake-indexeddb/auto';
import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';
import { createUiStore, UiStoreContext } from '../ui-store';
import { ShareButton } from './ShareButton';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
});

afterEach(async () => {
  await db.delete();
});

function renderButton(role: Role | null, trashed = false) {
  const store = createUiStore();
  const id = uuidv7();
  const { unmount } = render(
    <UiStoreContext value={store}>
      <ShareButton documentId={id} role={role} trashed={trashed} />
    </UiStoreContext>,
  );
  return { store, id, unmount };
}

test('the owner sees Share', () => {
  const { store, id } = renderButton('owner');
  fireEvent.click(screen.getByRole('button', { name: 'Share' }));
  expect(store.getState().shareDocumentId).toBe(id);
});

test('editors, commenters and viewers see People, which opens the same dialog', () => {
  for (const role of ['editor', 'commenter', 'viewer'] as const) {
    const { store, id, unmount } = renderButton(role);
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'People' }));
    expect(store.getState().shareDocumentId).toBe(id);
    unmount();
  }
});

test('hidden without access', () => {
  renderButton(null);
  expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
});

test('hidden on a trashed document', () => {
  for (const role of ['owner', 'editor'] as const) {
    const { unmount } = renderButton(role, true);
    expect(screen.queryByRole('button')).toBeNull();
    unmount();
  }
});

test('opens the share dialog', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  renderApp(db, `/documents/${id}`);
  const share = await screen.findByRole('button', { name: 'Share' });
  share.focus();
  fireEvent.click(share);
  await screen.findByRole('dialog', { name: 'Share "Notes"' });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => {
    expect(document.activeElement).toBe(share);
  });
});

test('icon-only on phones, still named Share', () => {
  installMatchMedia(false, 375);
  renderButton('owner');
  const share = screen.getByRole('button', { name: 'Share' });
  expect(share.textContent).toBe('');
  expect(share.getAttribute('aria-label')).toBe('Share');
});

test('icon-only on phones, named People for non-owners', () => {
  installMatchMedia(false, 375);
  renderButton('viewer');
  const people = screen.getByRole('button', { name: 'People' });
  expect(people.textContent).toBe('');
});
