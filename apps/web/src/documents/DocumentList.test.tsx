import { uuidv7 } from '@coauthor/shared';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { DocumentListItem } from './document-list';
import { DocumentList } from './DocumentList';
import { UiStoreProvider } from '../UiStoreProvider';

/** Renders the list inside a router of its own: rows hold `Link`s. */
async function renderList(items: DocumentListItem[] | undefined, query = '') {
  const rootRoute = createRootRoute({
    component: () => <DocumentList items={items} query={query} />,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const view = render(
    <UiStoreProvider>
      <RouterProvider router={router} />
    </UiStoreProvider>,
  );
  await router.load();
  return view;
}

const item = (title: string): DocumentListItem => ({
  id: uuidv7(),
  title,
  ownerName: 'You',
  lastEdited: null,
  isOwner: true,
  collaborators: [],
  starred: false,
  archived: false,
  lastOpened: null,
});

test('loading is busy and shows no rows', async () => {
  const { container } = await renderList(undefined);
  expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
});

test('empty shows Start your first document', async () => {
  await renderList([]);
  expect(await screen.findByRole('heading', { name: 'Start your first document' })).toBeTruthy();
  expect(
    screen.getByText('Documents you create, and those shared with you, appear here.'),
  ).toBeTruthy();
});

test('search filters by title, ignoring case and spaces', async () => {
  await renderList([item('Plan'), item('Budget plan'), item('Notes')], '  PLAN ');
  const links = await screen.findAllByRole('link');
  expect(links.map((link) => link.textContent)).toEqual(['Plan', 'Budget plan']);
});

test('no match says so', async () => {
  await renderList([item('Plan')], 'zebra');
  expect(await screen.findByRole('heading', { name: 'No documents match "zebra"' })).toBeTruthy();
});

test('a blank title is Untitled document', async () => {
  await renderList([item('   ')]);
  expect(await screen.findByRole('link', { name: 'Untitled document' })).toBeTruthy();
});

test('rows link to their document', async () => {
  const plan = item('Plan');
  await renderList([plan]);
  const link = await screen.findByRole('link', { name: 'Plan' });
  expect(link.getAttribute('href')).toBe(`/documents/${plan.id}`);
});

test('rows show owner and last edited', async () => {
  await renderList([item('Plan')]);
  const row = await screen.findByRole('listitem');
  expect(row.textContent).toContain('Owner: You');
  expect(row.textContent).toContain('Last edited: Not edited yet');
  expect(screen.getByRole('list', { name: 'All documents' })).toBeTruthy();
});

test('rows show their collaborators', async () => {
  const ben = uuidv7();
  await renderList([
    {
      ...item('Shared'),
      collaborators: [{ id: ben, person: { id: ben, displayName: 'Ben', avatarUrl: null } }],
    },
    item('Alone'),
  ]);
  expect(await screen.findByRole('img', { name: 'Collaborators: Ben' })).toBeTruthy();
  expect(screen.getAllByRole('img', { name: /^Collaborators/ })).toHaveLength(1);
});
