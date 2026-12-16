import 'fake-indexeddb/auto';
import {
  bindUser,
  createDocument,
  setArchived,
  trashDocument,
  type LocalDatabase,
} from '@coauthor/sync';
import { uuidv7 } from '@coauthor/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderApp, testDatabase } from '../test/render-app';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  await db.delete();
});

const rowTitles = () =>
  within(screen.getByRole('list', { name: 'All documents' }))
    .queryAllByRole('listitem')
    .map((row) => row.querySelector('a')?.textContent);

test("shows the user's documents", async () => {
  await createDocument(db, { title: 'Older' });
  await createDocument(db, { title: 'Newer' });

  renderApp(db, '/');

  await waitFor(() => {
    expect(rowTitles()).toEqual(['Newer', 'Older']);
  });
});

test('the list follows the database live', async () => {
  const a = await createDocument(db, { title: 'A' });
  renderApp(db, '/');
  await waitFor(() => {
    expect(rowTitles()).toEqual(['A']);
  });

  const b = await createDocument(db, { title: 'B' });
  await waitFor(() => {
    expect(rowTitles()).toEqual(['B', 'A']);
  });

  await trashDocument(db, a);
  await waitFor(() => {
    expect(rowTitles()).toEqual(['B']);
  });

  await setArchived(db, b, true);
  expect(
    await screen.findByRole('heading', { name: 'All your documents are archived' }),
  ).toBeTruthy();
});

test('the heading stays All documents', async () => {
  renderApp(db, '/');
  const main = await screen.findByRole('main');
  expect(
    await within(main).findByRole('heading', { level: 1, name: 'All documents' }),
  ).toBeTruthy();
});

test('a row opens its document', async () => {
  const id = await createDocument(db, { title: '' });
  const { router } = renderApp(db, '/');

  fireEvent.click(await screen.findByRole('link', { name: 'Untitled document' }));

  await waitFor(() => {
    expect(router.state.location.pathname).toBe(`/documents/${id}`);
  });
  // The owner gets the document screen: the title field and the editor.
  expect(await screen.findByRole('textbox', { name: 'Title' })).toBeTruthy();
  expect(await screen.findByRole('textbox', { name: 'Untitled document' })).toBeTruthy();
});

test('an unknown document id says so', async () => {
  renderApp(db, `/documents/${uuidv7()}`);
  expect(await screen.findByText("This document isn't on this device.")).toBeTruthy();
});
