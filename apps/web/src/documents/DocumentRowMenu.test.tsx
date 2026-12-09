import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderApp, testDatabase } from '../test/render-app';
import { putDocument, putGrant } from '../test/seed';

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

const menuButton = () => screen.findByRole('button', { name: 'More actions for "Notes"' });
const items = () => screen.getAllByRole('menuitem').map((item) => item.textContent);

test('Open and, for the owner, Share', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { router } = renderApp(db, '/');
  fireEvent.click(await menuButton());
  expect(items()).toEqual(['Open', 'Share']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Open' }));
  await waitFor(() => {
    expect(router.state.location.pathname).toBe(`/documents/${id}`);
  });
});

test('no Share for a non-owner', async () => {
  const document = await putDocument(db, { title: 'Notes' });
  await putGrant(db, document.id, uuidv7(), 'owner');
  await putGrant(db, document.id, userId, 'editor');
  renderApp(db, '/');
  fireEvent.click(await menuButton());
  expect(items()).toEqual(['Open']);
});

test('Share opens the dialog and focus comes back to the "⋯"', async () => {
  await createDocument(db, { title: 'Notes' });
  renderApp(db, '/');
  const button = await menuButton();
  fireEvent.click(button);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }));
  await screen.findByRole('dialog', { name: 'Share "Notes"' });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => {
    expect(document.activeElement).toBe(button);
  });
});
