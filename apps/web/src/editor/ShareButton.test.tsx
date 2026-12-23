import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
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

function renderButton(access: 'share' | 'people') {
  const store = createUiStore();
  const id = uuidv7();
  render(
    <UiStoreContext value={store}>
      <ShareButton documentId={id} access={access} />
    </UiStoreContext>,
  );
  return { store, id };
}

test('the owner sees Share', () => {
  const { store, id } = renderButton('share');
  fireEvent.click(screen.getByRole('button', { name: 'Share' }));
  expect(store.getState().shareDocumentId).toBe(id);
});

test('everyone else with access sees People, which opens the same dialog', () => {
  const { store, id } = renderButton('people');
  expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'People' }));
  expect(store.getState().shareDocumentId).toBe(id);
});

test('opens the share dialog', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  renderApp(db, `/documents/${id}`);
  const share = await screen.findByRole('button', { name: 'Share' });
  share.focus();
  fireEvent.click(share);
  await screen.findByRole('dialog', { name: 'Share "Notes"' });
  const close = screen.getByRole('button', { name: 'Close' });
  expect(close.title).toBe('Close');
  fireEvent.click(close);
  await waitFor(() => {
    expect(document.activeElement).toBe(share);
  });
});

test('icon-only on phones, still named Share', () => {
  installMatchMedia(false, 375);
  renderButton('share');
  const share = screen.getByRole('button', { name: 'Share' });
  expect(share.textContent).toBe('');
  expect(share.getAttribute('aria-label')).toBe('Share');
  expect(share.title).toBe('Share');
});

test('icon-only on phones, named People for non-owners', () => {
  installMatchMedia(false, 375);
  renderButton('people');
  const people = screen.getByRole('button', { name: 'People' });
  expect(people.textContent).toBe('');
});
