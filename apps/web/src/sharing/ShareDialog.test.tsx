import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, trashDocument, type LocalDatabase } from '@coauthor/sync';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';
import type { UiStore } from '../ui-store';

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

const dialog = () => screen.queryByRole('dialog');

async function openFor(uiStore: UiStore, id: Uuid) {
  act(() => {
    uiStore.getState().openShare(id);
  });
  return screen.findByRole('dialog', { name: 'Share "Notes"' });
}

test("opens with the document's title", async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  const shown = await openFor(uiStore, id);
  expect(shown.hasAttribute('open')).toBe(true);
  expect(screen.getByRole('region', { name: 'Add people' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'People with access' })).toBeTruthy();
});

test('closes from the close button and from Escape', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');

  await openFor(uiStore, id);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => {
    expect(dialog()).toBeNull();
  });
  expect(uiStore.getState().shareDocumentId).toBeNull();

  const shown = await openFor(uiStore, id);
  fireEvent(shown, new Event('cancel', { cancelable: true }));
  await waitFor(() => {
    expect(dialog()).toBeNull();
  });
  expect(uiStore.getState().shareDocumentId).toBeNull();
});

test('closes when the document is trashed, purged or removed', async () => {
  const { uiStore } = renderApp(db, '/');

  const trashed = await createDocument(db, { title: 'Notes' });
  await openFor(uiStore, trashed);
  await trashDocument(db, trashed);
  await waitFor(() => {
    expect(uiStore.getState().shareDocumentId).toBeNull();
  });

  const purged = await createDocument(db, { title: 'Notes' });
  await openFor(uiStore, purged);
  await db.documents.update(purged, { purgedAt: '2026-12-09T10:00:00.000Z' });
  await waitFor(() => {
    expect(uiStore.getState().shareDocumentId).toBeNull();
  });

  const removed = await createDocument(db, { title: 'Notes' });
  await openFor(uiStore, removed);
  await db.documents.delete(removed);
  await waitFor(() => {
    expect(uiStore.getState().shareDocumentId).toBeNull();
  });
  expect(dialog()).toBeNull();
});

test("closes when the server rejects the document's create", async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  await openFor(uiStore, id);
  await db.documents.update(id, { syncState: 'conflict', conflictReason: 'invalid' });
  await waitFor(() => {
    expect(uiStore.getState().shareDocumentId).toBeNull();
  });
  expect(dialog()).toBeNull();
});

test("stays open when the user's role changes", async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  await openFor(uiStore, id);
  await db.accessGrants.update(['document', id, 'user', userId], { role: 'editor' });
  await waitFor(() => {
    expect(screen.queryByRole('region', { name: 'Add people' })).toBeNull();
  });
  expect(uiStore.getState().shareDocumentId).toBe(id);
  expect(dialog()).not.toBeNull();
});

test('closes when the user loses access', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  await openFor(uiStore, id);
  await db.accessGrants.update(['document', id, 'user', userId], {
    revokedAt: '2026-12-14T09:00:00.000Z',
  });
  await waitFor(() => {
    expect(uiStore.getState().shareDocumentId).toBeNull();
  });
});

test('closes on navigation', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore, router } = renderApp(db, '/');
  await openFor(uiStore, id);
  await act(async () => {
    await router.navigate({ to: '/documents/$documentId', params: { documentId: id } });
  });
  await waitFor(() => {
    expect(uiStore.getState().shareDocumentId).toBeNull();
  });
});

test('returns focus to what opened it', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  const opener = await screen.findByRole('link', { name: 'Notes' });
  opener.focus();
  await openFor(uiStore, id);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => {
    expect(document.activeElement).toBe(opener);
  });
});

test('is full-screen on phones', async () => {
  installMatchMedia(false, 375);
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  const shown = await openFor(uiStore, id);
  expect(shown.getAttribute('data-layout')).toBe('phone');
});

test('a click inside the dialog, even on blank space, keeps it open', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  const shown = await openFor(uiStore, id);
  const body = shown.querySelector('.share-dialog-body');
  if (body === null) throw new Error('no body');
  fireEvent.pointerDown(body);
  fireEvent.click(body);
  expect(uiStore.getState().shareDocumentId).toBe(id);

  // A drag that starts inside and ends on the backdrop doesn't close it either.
  fireEvent.pointerDown(body);
  fireEvent.click(shown);
  expect(uiStore.getState().shareDocumentId).toBe(id);

  fireEvent.pointerDown(shown);
  fireEvent.click(shown);
  await waitFor(() => {
    expect(uiStore.getState().shareDocumentId).toBeNull();
  });
});

test('opening puts focus in the search field', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  await openFor(uiStore, id);
  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Add people' }));
  });
});

test('opening puts focus in the search field when the role loads after the document', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  await screen.findByRole('link', { name: 'Notes' });
  let loadRole = () => {};
  const held = new Promise<void>((resolve) => {
    loadRole = resolve;
  });
  const get = db.accessGrants.get.bind(db.accessGrants) as (key: unknown) => Promise<unknown>;
  const spy = vi
    .spyOn(db.accessGrants, 'get')
    .mockImplementation(((key: unknown) =>
      get(key).then((grant) => held.then(() => grant))) as never);

  act(() => {
    uiStore.getState().openShare(id);
  });
  await waitFor(() => {
    expect(spy).toHaveBeenCalled();
  });
  // Time for the document's row to arrive on its own.
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  loadRole();

  const field = await screen.findByRole('searchbox', { name: 'Add people' });
  await waitFor(() => {
    expect(document.activeElement).toBe(field);
  });
});

test('the copy setting is the owner’s alone', async () => {
  const id = await createDocument(db, { title: 'Notes' });
  const { uiStore } = renderApp(db, '/');
  await openFor(uiStore, id);
  const setting = { name: 'Let people with access make a copy' };
  expect(screen.getByRole('checkbox', setting)).toBeTruthy();

  await db.accessGrants.update(['document', id, 'user', userId], { role: 'editor' });
  await waitFor(() => {
    expect(screen.queryByRole('checkbox', setting)).toBeNull();
  });
});
