import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  createDocument,
  setArchived,
  setStarred,
  trashDocument,
  type LocalDatabase,
} from '@coauthor/sync';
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

test('the owner can open, share, star, archive and trash', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { router } = renderApp(db, '/');
  fireEvent.click(await menuButton());
  expect(items()).toEqual(['Open', 'Share', 'Star', 'Archive', 'Move to trash']);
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
  expect(items()).toEqual(['Open', 'Star', 'Archive']);
});

test('a starred document offers Unstar', async () => {
  await setStarred(db, await createDocument(db, { title: 'Notes' }), true);
  renderApp(db, '/');
  fireEvent.click(await menuButton());
  expect(items()).toEqual(['Open', 'Share', 'Unstar', 'Archive', 'Move to trash']);
});

test('an archived document offers Unarchive', async () => {
  await setArchived(db, await createDocument(db, { title: 'Notes' }), true);
  renderApp(db, '/archived');
  fireEvent.click(await menuButton());
  expect(items()).toEqual(['Open', 'Share', 'Star', 'Unarchive', 'Move to trash']);
});

test('a document in Trash can be restored or deleted forever, nothing else', async () => {
  await trashDocument(db, await createDocument(db, { title: 'Notes' }));
  renderApp(db, '/trash');
  fireEvent.click(await menuButton());
  expect(items()).toEqual(['Restore', 'Delete forever']);
  const tone = (name: string) => screen.getByRole('menuitem', { name }).dataset.tone;
  expect(tone('Restore')).toBeUndefined();
  expect(tone('Delete forever')).toBe('danger');
});

test('Move to trash has the danger tone', async () => {
  await createDocument(db, { title: 'Notes' });
  renderApp(db, '/');
  fireEvent.click(await menuButton());
  expect(screen.getByRole('menuitem', { name: 'Move to trash' }).dataset.tone).toBe('danger');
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

test('a document whose create was rejected only opens', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  await db.documents.update(id, { syncState: 'conflict', conflictReason: 'invalid' });
  renderApp(db, '/');
  fireEvent.click(await menuButton());
  expect(items()).toEqual(['Open']);
});

test('the icon-only button has a tooltip in the words of its name', async () => {
  await createDocument(db, { title: 'Notes' });
  renderApp(db, '/');
  expect((await menuButton()).title).toBe('More actions for "Notes"');
});
