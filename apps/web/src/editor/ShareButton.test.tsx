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

test('only the owner sees Share', () => {
  for (const role of ['editor', 'commenter', 'viewer', null] as const) {
    const { unmount } = renderButton(role);
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    unmount();
  }
  const { store, id } = renderButton('owner');
  fireEvent.click(screen.getByRole('button', { name: 'Share' }));
  expect(store.getState().shareDocumentId).toBe(id);
});

test('hidden on a trashed document', () => {
  renderButton('owner', true);
  expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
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
