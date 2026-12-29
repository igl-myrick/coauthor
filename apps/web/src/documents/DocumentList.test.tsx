import { uuidv7 } from '@coauthor/shared';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { DocumentListItem } from './document-list';
import type { ListName } from './document-lists';
import { DocumentList } from './DocumentList';
import { UiStoreProvider } from '../UiStoreProvider';

/** Renders the list inside a router of its own: rows hold `Link`s. */
async function renderList(list: ListName, items: DocumentListItem[] | undefined, query = '') {
  const result = items === undefined ? undefined : { items, hasArchived: false };
  const rootRoute = createRootRoute({
    component: () => (
      <DocumentList
        list={list}
        result={result}
        query={query}
        onAction={vi.fn()}
        onNotSaved={vi.fn()}
        waiting={new Set()}
      />
    ),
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
  trashedAt: null,
  notSaved: null,
});

test('loading is busy and shows no rows', async () => {
  const { container } = await renderList('all', undefined);
  expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
});

test('empty shows Start your first document', async () => {
  await renderList('all', []);
  expect(await screen.findByRole('heading', { name: 'Start your first document' })).toBeTruthy();
  expect(
    screen.getByText('Documents you create, and those shared with you, appear here.'),
  ).toBeTruthy();
});

test('search filters by title, ignoring case and spaces', async () => {
  await renderList('all', [item('Plan'), item('Budget plan'), item('Notes')], '  PLAN ');
  const links = await screen.findAllByRole('link');
  expect(links.map((link) => link.textContent)).toEqual(['Plan', 'Budget plan']);
});

test('no match says so', async () => {
  await renderList('all', [item('Plan')], 'zebra');
  expect(await screen.findByRole('heading', { name: 'No documents match "zebra"' })).toBeTruthy();
});

test('a blank title is Untitled document', async () => {
  await renderList('all', [item('   ')]);
  expect(await screen.findByRole('link', { name: 'Untitled document' })).toBeTruthy();
});

test('rows link to their document', async () => {
  const plan = item('Plan');
  await renderList('all', [plan]);
  const link = await screen.findByRole('link', { name: 'Plan' });
  expect(link.getAttribute('href')).toBe(`/documents/${plan.id}`);
});

test('rows show owner and last edited', async () => {
  await renderList('all', [item('Plan')]);
  const row = await screen.findByRole('listitem');
  expect(row.textContent).toContain('Owner: You');
  expect(row.textContent).toContain('Last edited: Not edited yet');
  expect(screen.getByRole('list', { name: 'All documents' })).toBeTruthy();
});

test('rows show their collaborators', async () => {
  const ben = uuidv7();
  await renderList('all', [
    {
      ...item('Shared'),
      collaborators: [{ id: ben, person: { id: ben, displayName: 'Ben', avatarUrl: null } }],
    },
    item('Alone'),
  ]);
  expect(await screen.findByRole('img', { name: 'Collaborators: Ben' })).toBeTruthy();
  expect(screen.getAllByRole('img', { name: /^Collaborators/ })).toHaveLength(1);
});

test('a search for untitled finds documents without a title', async () => {
  await renderList('all', [item(''), item('Plan')], 'untitled');
  const links = await screen.findAllByRole('link');
  expect(links.map((link) => link.textContent)).toEqual(['Untitled document']);
});

test('Recent shows when each was last opened', async () => {
  await renderList('recent', [{ ...item('Plan'), lastOpened: '2025-03-04T12:00:00Z' }]);
  const row = await screen.findByRole('listitem');
  expect(row.textContent).toContain('Last opened: Mar 4, 2025');
  expect(row.textContent).not.toContain('Last edited');
  // The column's label, which is hidden from screen readers.
  expect(screen.getByText('Last opened')).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Recent' })).toBeTruthy();
});

const TRASH_NOTE = 'Documents in Trash are deleted forever after 30 days.';

test('Trash shows when each was trashed, and how long it keeps them', async () => {
  await renderList('trash', [{ ...item('Plan'), trashedAt: '2025-03-04T12:00:00Z' }]);
  const row = await screen.findByRole('listitem');
  expect(row.textContent).toContain('Trashed: Mar 4, 2025');
  expect(screen.getByText('Trashed')).toBeTruthy();
  expect(screen.getByText(TRASH_NOTE)).toBeTruthy();
});

test('an empty Trash, and other lists, have no such note', async () => {
  const empty = await renderList('trash', []);
  await screen.findByRole('heading', { name: 'Nothing in Trash' });
  expect(screen.queryByText(TRASH_NOTE)).toBeNull();
  empty.unmount();
  await renderList('archived', [item('Plan')]);
  await screen.findByRole('listitem');
  expect(screen.queryByText(TRASH_NOTE)).toBeNull();
});

test('a starred row says so, and its link keeps the title as its name', async () => {
  await renderList('all', [{ ...item('Plan'), starred: true }, item('Notes')]);
  expect(await screen.findAllByText('Starred')).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Plan' })).toBeTruthy();
});

test.each([
  ['recent', 'Nothing opened yet', 'Documents you open appear here.'],
  ['starred', 'No starred documents', 'Star a document to find it here.'],
  ['shared', 'Nothing shared with you', 'Documents others share with you appear here.'],
  ['archived', 'Nothing archived', 'Documents you archive appear here.'],
  ['trash', 'Nothing in Trash', 'Documents you move to Trash appear here for 30 days.'],
] as const)('empty %s says what goes there', async (list, heading, line) => {
  await renderList(list, []);
  expect(await screen.findByRole('heading', { name: heading })).toBeTruthy();
  expect(screen.getByText(line)).toBeTruthy();
});
