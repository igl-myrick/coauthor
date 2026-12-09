import 'fake-indexeddb/auto';
import { uuidv7, type ProfileSearchRow, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { renderApp, testDatabase } from '../test/render-app';

let db: LocalDatabase;
let userId: Uuid;
let documentId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
  documentId = await createDocument(db, { title: 'Notes' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  // TanStack Query tracks online state app-wide from the window's events; the offline test
  // leaves it offline.
  onlineManager.setOnline(true);
  await db.delete();
});

const ana: ProfileSearchRow = {
  id: uuidv7(),
  display_name: 'Ana',
  email: 'ana@example.com',
  avatar_url: null,
};

/** The app with the share dialog open, `search_profiles` answering with `answer`. */
async function open(answer: () => Promise<unknown> = () => Promise.resolve([ana])) {
  const supabase = fakeSupabase();
  supabase.rpc.mockImplementation(((name: string) =>
    name === 'search_profiles'
      ? answer().then(
          (data) => ({ data, error: null }),
          (error: unknown) => ({ data: null, error }),
        )
      : Promise.resolve({ data: 0, error: null })) as never);
  const app = renderApp(db, '/', supabase);
  act(() => {
    app.uiStore.getState().openShare(documentId);
  });
  await screen.findByRole('dialog', { name: 'Share "Notes"' });
  return app;
}

const field = () => screen.getByRole('searchbox', { name: 'Add people' });
const role = () => screen.getByRole('combobox', { name: 'Role' });
const type = (text: string) => {
  fireEvent.change(field(), { target: { value: text } });
};
const results = () => screen.findByRole('list', { name: 'Search results' });
const grantsOn = () =>
  db.accessGrants.where('[resourceType+resourceId]').equals(['document', documentId]).toArray();
const grantSets = async () =>
  (await db.outbox.toArray()).filter((entry) => entry.op === 'grant.set');

test('adds a person with the chosen role', async () => {
  await open();
  expect((role() as HTMLSelectElement).value).toBe('editor');
  fireEvent.change(role(), { target: { value: 'commenter' } });
  type('ana');
  fireEvent.click(within(await results()).getByRole('button', { name: 'Add Ana' }));

  await waitFor(async () => {
    expect((await grantsOn()).find((g) => g.principalId === ana.id)?.role).toBe('commenter');
  });
  expect(await grantSets()).toHaveLength(1);
  expect(await screen.findByText('Added Ana as commenter')).toBeTruthy();
  expect((field() as HTMLInputElement).value).toBe('');
  expect(document.activeElement).toBe(field());
});

test('a collaborator shows Has access, a rejected grant Not saved', async () => {
  const ben: ProfileSearchRow = { ...ana, id: uuidv7(), display_name: 'Ben' };
  const cara: ProfileSearchRow = { ...ana, id: uuidv7(), display_name: 'Cara' };
  const base = (await grantsOn())[0];
  if (base === undefined) throw new Error('no owner grant');
  await db.accessGrants.bulkPut([
    { ...base, id: uuidv7(), principalId: ben.id, role: 'editor' },
    { ...base, id: uuidv7(), principalId: cara.id, role: 'viewer', syncState: 'conflict' },
  ]);
  await open(() => Promise.resolve([ana, ben, cara]));
  type('a');
  const list = await results();
  const item = (name: string) => within(list).getByText(name).closest('li') as HTMLElement;
  await waitFor(() => {
    expect(within(item('Ben')).getByText('Has access')).toBeTruthy();
  });
  expect(within(item('Cara')).getByText('Not saved')).toBeTruthy();
  expect(within(item('Ana')).getByRole('button', { name: 'Add Ana' })).toBeTruthy();
  expect(within(item('Ben')).queryByRole('button')).toBeNull();
});

test('the second click on Add writes nothing more', async () => {
  await open();
  type('ana');
  const add = within(await results()).getByRole('button', { name: 'Add Ana' });
  fireEvent.click(add);
  fireEvent.click(add);
  await screen.findByText('Added Ana as editor');
  expect(await grantSets()).toHaveLength(1);

  type('ana');
  const again = await results();
  await waitFor(() => {
    expect(within(again).getByText('Has access')).toBeTruthy();
  });
});

test('Searching… only after 300 ms', async () => {
  const { supabase } = await open(() => new Promise(() => {}));
  type('ana');
  await waitFor(() => {
    expect(supabase.rpc).toHaveBeenCalledWith('search_profiles', { p_query: 'ana' });
  });
  expect(screen.queryByText('Searching…')).toBeNull();
  expect(await screen.findByText('Searching…')).toBeTruthy();
});

test('no results, and errors', async () => {
  let fail = false;
  await open(() => (fail ? Promise.reject(new Error('down')) : Promise.resolve([])));
  type('zed@example.com');
  expect(
    await screen.findByText(
      "No one found. People you haven't shared with yet are found by their full email address.",
    ),
  ).toBeTruthy();
  fail = true;
  type('zed');
  expect(await screen.findByText("Couldn't search. Try again.")).toBeTruthy();
});

test('offline mid-search hides results and disables adding', async () => {
  await open();
  type('ana');
  await results();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
  expect(await screen.findByText('Connect to the internet to add people.')).toBeTruthy();
  expect((field() as HTMLInputElement).disabled).toBe(true);
  expect((role() as HTMLSelectElement).disabled).toBe(true);
  expect(screen.queryByRole('list', { name: 'Search results' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'People with access' })).toBeTruthy();
});

test('no session disables search', async () => {
  const { sessionStatus } = await open();
  act(() => {
    sessionStatus.setState({ hasSession: false });
  });
  expect(await screen.findByText('Sign in again to add people.')).toBeTruthy();
  expect((field() as HTMLInputElement).disabled).toBe(true);
});

test('clearing the field clears the results', async () => {
  await open();
  type('ana');
  await results();
  type('');
  await waitFor(() => {
    expect(screen.queryByRole('list', { name: 'Search results' })).toBeNull();
  });
});
