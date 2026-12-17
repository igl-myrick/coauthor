import 'fake-indexeddb/auto';
import { uuidv7, type ProfileSearchRow, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { renderApp, testDatabase } from '../test/render-app';
import { putRejectedChange } from '../test/seed';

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
      : Promise.resolve({ data: name === 'list_invites' ? [] : 0, error: null })) as never);
  const app = renderApp(db, '/', supabase);
  act(() => {
    app.uiStore.getState().openShare(documentId);
  });
  await screen.findByRole('dialog', { name: 'Share "Notes"' });
  return app;
}

const field = () => screen.getByRole('searchbox', { name: 'Add people' });
/** Opens a result's Add menu and chooses a role (`Add as editor`, …). */
async function addAs(name: string, role: string, button?: HTMLElement) {
  const add = button ?? within(await results()).getByRole('button', { name: `Add ${name}` });
  fireEvent.click(add);
  fireEvent.click(await screen.findByRole('menuitem', { name: `Add as ${role}` }));
}
const type = (text: string) => {
  fireEvent.change(field(), { target: { value: text } });
};
const results = () => screen.findByRole('list', { name: 'Search results' });
const grantsOn = () =>
  db.accessGrants.where('[resourceType+resourceId]').equals(['document', documentId]).toArray();
const grantSets = async () =>
  (await db.outbox.toArray()).filter((entry) => entry.op === 'grant.set');

test('has no Role select: Add offers the three roles', async () => {
  await open();
  expect(screen.queryByRole('combobox')).toBeNull();
  type('ana');
  fireEvent.click(within(await results()).getByRole('button', { name: 'Add Ana' }));
  const menu = await screen.findByRole('menu', { name: 'Add Ana as' });
  expect(
    within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent),
  ).toEqual(['Add as editor', 'Add as commenter', 'Add as viewer']);
  expect(await grantSets()).toHaveLength(0);
});

test('Escape closes the Add menu, writes nothing, and returns focus to Add', async () => {
  await open();
  type('ana');
  const add = within(await results()).getByRole('button', { name: 'Add Ana' });
  fireEvent.click(add);
  fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Add as editor' }), {
    key: 'Escape',
  });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(add);
  expect(await grantSets()).toHaveLength(0);
});

test('adds a person with the chosen role', async () => {
  await open();
  type('ana');
  await addAs('Ana', 'commenter');

  await waitFor(async () => {
    expect((await grantsOn()).find((g) => g.principalId === ana.id)?.role).toBe('commenter');
  });
  expect(await grantSets()).toHaveLength(1);
  expect(await screen.findByText('Added Ana as commenter')).toBeTruthy();
  expect((field() as HTMLInputElement).value).toBe('');
  expect(document.activeElement).toBe(field());
});

test('a collaborator shows Has access, and can not be added again', async () => {
  const ben: ProfileSearchRow = { ...ana, id: uuidv7(), display_name: 'Ben' };
  const base = (await grantsOn())[0];
  if (base === undefined) throw new Error('no owner grant');
  await db.accessGrants.put({ ...base, id: uuidv7(), principalId: ben.id, role: 'editor' });
  await open(() => Promise.resolve([ana, ben]));
  type('a');
  const list = await results();
  const item = (name: string) => within(list).getByText(name).closest('li') as HTMLElement;
  await waitFor(() => {
    expect(within(item('Ben')).getByText('Has access')).toBeTruthy();
  });
  expect(within(item('Ana')).getByRole('button', { name: 'Add Ana' })).toBeTruthy();
  expect(within(item('Ben')).queryByRole('button')).toBeNull();
});

test('someone whose share was rejected can be added again', async () => {
  await putRejectedChange(db, documentId, {
    op: 'grant.set',
    payload: { id: uuidv7(), resourceId: documentId, principalId: ana.id, role: 'editor' },
    reason: 'forbidden',
  });
  await open();
  type('ana');
  expect(within(await results()).getByRole('button', { name: 'Add Ana' })).toBeTruthy();
});

test('a second choice while adding writes nothing more', async () => {
  await open();
  type('ana');
  const add = within(await results()).getByRole('button', { name: 'Add Ana' });
  // Both choices in the same tick, before the first add's write resolves.
  for (const role of ['editor', 'viewer']) {
    fireEvent.click(add);
    fireEvent.click(screen.getByRole('menuitem', { name: `Add as ${role}` }));
  }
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
  type('zedd');
  expect(
    await screen.findByText(
      'No one found. To share with someone new, type their full email address.',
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

test('a failed add says so', async () => {
  await open();
  vi.spyOn(db.accessGrants, 'put').mockRejectedValue(new Error('quota'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  type('ana');
  await addAs('Ana', 'editor');
  expect((await screen.findByRole('alert')).textContent).toBe("Couldn't add Ana. Try again.");
  expect(await grantSets()).toHaveLength(0);
});

test('going offline with focus in the search keeps focus in the dialog', async () => {
  await open();
  field().focus();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
  await screen.findByText('Connect to the internet to add people.');
  expect(document.activeElement).toBe(screen.getByRole('dialog'));
});

test('results for older text cannot be added while the new search waits', async () => {
  let release: (rows: unknown) => void = () => {};
  let first = true;
  const { supabase } = await open(() => {
    if (first) {
      first = false;
      return Promise.resolve([ana]);
    }
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  type('an');
  const list = await results();
  expect(within(list).getByRole('button', { name: 'Add Ana' })).toHaveProperty('disabled', false);
  type('ana');
  expect(within(list).getByRole('button', { name: 'Add Ana' })).toHaveProperty('disabled', true);
  expect(list.getAttribute('aria-busy')).toBe('true');
  await waitFor(() => {
    expect(supabase.rpc).toHaveBeenCalledWith('search_profiles', { p_query: 'ana' });
  });
  act(() => {
    release([ana]);
  });
  await waitFor(() => {
    expect(
      within(screen.getByRole('list', { name: 'Search results' })).getByRole('button', {
        name: 'Add Ana',
      }),
    ).toHaveProperty('disabled', false);
  });
});

test('adding the same name twice is announced twice', async () => {
  const ana2: ProfileSearchRow = { ...ana, id: uuidv7(), email: 'ana2@example.com' };
  await open(() => Promise.resolve([ana, ana2]));
  const status = within(screen.getByRole('dialog')).getByRole('status');
  const seen: string[] = [];
  const observer = new MutationObserver(() => {
    seen.push(status.textContent ?? '');
  });
  observer.observe(status, { childList: true, characterData: true, subtree: true });

  type('ana');
  await addAs(
    'Ana',
    'editor',
    within(await results()).getAllByRole('button', { name: 'Add Ana' })[0],
  );
  await waitFor(() => {
    expect(seen).toContain('Added Ana as editor');
  });
  type('ana');
  const second = within(await results()).getAllByRole('button', { name: 'Add Ana' });
  await addAs('Ana', 'editor', second[0]);
  await waitFor(() => {
    expect(seen.filter((text) => text === 'Added Ana as editor')).toHaveLength(2);
  });
  observer.disconnect();
  const firstAt = seen.indexOf('Added Ana as editor');
  expect(seen.slice(firstAt + 1)).toContain('');
});
