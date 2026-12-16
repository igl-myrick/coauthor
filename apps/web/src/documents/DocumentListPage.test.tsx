import 'fake-indexeddb/auto';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, createDocument, setArchived, type LocalDatabase } from '@coauthor/sync';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  await db.delete();
});

const PAGES = [
  ['/', 'All documents'],
  ['/recent', 'Recent'],
  ['/starred', 'Starred'],
  ['/shared', 'Shared with you'],
  ['/archived', 'Archived'],
  ['/trash', 'Trash'],
] as const;

const rail = () => within(screen.getByRole('navigation', { name: 'Main' }));

test.each(PAGES)('%s is the %s list', async (path, title) => {
  renderApp(db, path);

  expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy();
  const current = rail()
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page');
  expect(current.map((link) => link.textContent)).toEqual([title]);
});

test('each list shows its own documents', async () => {
  await createDocument(db, { title: 'Here' });
  await setArchived(db, await createDocument(db, { title: 'Away' }), true);
  renderApp(db, '/archived');

  const list = await screen.findByRole('list', { name: 'Archived' });
  expect(
    within(list)
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual(['Away']);

  fireEvent.click(rail().getByRole('link', { name: 'All documents' }));
  const all = await screen.findByRole('list', { name: 'All documents' });
  expect(
    within(all)
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual(['Here']);
});

test('moving to another list clears the search', async () => {
  renderApp(db, '/');
  const search = () =>
    screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search documents' });
  await screen.findByRole('heading', { level: 1, name: 'All documents' });
  fireEvent.change(search(), { target: { value: 'zebra' } });

  fireEvent.click(rail().getByRole('link', { name: 'Starred' }));

  await screen.findByRole('heading', { level: 1, name: 'Starred' });
  expect(search().value).toBe('');
});

test.each(PAGES)('on phones, %s has New document in its header', async (path, title) => {
  installMatchMedia(false, 375);
  // So All documents shows no second button in its empty state.
  await createDocument(db, { title: 'One' });
  renderApp(db, path);

  await screen.findByRole('heading', { level: 1, name: title });
  expect(await screen.findByRole('button', { name: 'New document' })).toBeTruthy();
});

test('with everything archived, All documents points to Archived', async () => {
  await setArchived(db, await createDocument(db, { title: 'Away' }), true);
  renderApp(db, '/');

  expect(
    await screen.findByRole('heading', { name: 'All your documents are archived' }),
  ).toBeTruthy();
  const main = within(screen.getByRole('main'));
  const link = main.getByRole('link', { name: 'Archived' });
  expect(link.closest('p')?.textContent).toBe('Find them in Archived.');
  expect(link.getAttribute('href')).toBe('/archived');
  expect(main.getByRole('button', { name: 'New document' })).toBeTruthy();
});
