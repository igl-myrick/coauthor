import 'fake-indexeddb/auto';
import { uuidv7, type ProfileSearchRow, type Role, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  createDocument,
  type AccessGrantRecord,
  type LocalDatabase,
  type ProfileRecord,
} from '@coauthor/sync';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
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
  await db.delete();
});

const AT = '2026-12-01T09:00:00.000Z';

async function grant(principalId: Uuid, role: Role, overrides: Partial<AccessGrantRecord> = {}) {
  const owner = await db.accessGrants.get(['document', documentId, 'user', userId]);
  if (owner === undefined) throw new Error('no owner grant');
  await db.accessGrants.put({
    ...owner,
    id: uuidv7(),
    principalId,
    role,
    syncState: 'synced',
    ...overrides,
  });
}

async function profile(id: Uuid, displayName: string, overrides: Partial<ProfileRecord> = {}) {
  await db.profiles.put({
    id,
    displayName,
    email: `${displayName.split(' ')[0]?.toLowerCase() ?? 'x'}@example.com`,
    avatarUrl: null,
    createdAt: AT,
    updatedAt: AT,
    changeSeq: 1,
    deletedAt: null,
    ...overrides,
  });
}

async function open(search: ProfileSearchRow[] = []) {
  const supabase = fakeSupabase();
  supabase.rpc.mockImplementation(((name: string) =>
    Promise.resolve({
      data: name === 'search_profiles' ? search : name === 'list_invites' ? [] : 0,
      error: null,
    })) as never);
  const app = renderApp(db, '/', supabase);
  act(() => {
    app.uiStore.getState().openShare(documentId);
  });
  await screen.findByRole('dialog', { name: 'Share "Notes"' });
  return app;
}

const people = () => screen.getByRole('list', { name: 'People with access' });
const rows = () =>
  within(people())
    .getAllByRole('listitem')
    .map((row) => row.textContent);
const rowOf = (name: string) =>
  within(people()).getByText(name, { selector: '.share-dialog-person-name' }).closest('li')!;

test('the owner first, as You, even without their own profile', async () => {
  const ben = uuidv7();
  await profile(ben, 'Ben');
  await grant(ben, 'editor');
  await open();
  await waitFor(() => {
    expect(within(people()).getAllByRole('listitem')).toHaveLength(2);
  });
  expect(rows()[0]).toContain('You');
  expect(rows()[0]).toContain('Owner');
});

test('roles as text', async () => {
  const [ben, cara, dev] = [uuidv7(), uuidv7(), uuidv7()];
  await profile(ben, 'Ben');
  await profile(cara, 'Cara');
  await profile(dev, 'Dev');
  await grant(ben, 'editor');
  await grant(cara, 'commenter');
  await grant(dev, 'viewer');
  await open();
  await waitFor(() => {
    expect(within(people()).getAllByRole('listitem')).toHaveLength(4);
  });
  expect(within(rowOf('Ben')).getByText('Editor')).toBeTruthy();
  expect(within(rowOf('Cara')).getByText('Commenter')).toBeTruthy();
  expect(within(rowOf('Dev')).getByText('Viewer')).toBeTruthy();
  expect(within(rowOf('Ben')).getByText('ben@example.com')).toBeTruthy();
});

test('a just-added person shows their search name until the profile arrives', async () => {
  const ana: ProfileSearchRow = {
    id: uuidv7(),
    display_name: 'Ana',
    email: 'ana@example.com',
    avatar_url: null,
  };
  await open([ana]);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Add people' }), {
    target: { value: 'ana' },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Add Ana' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Add as editor' }));
  await waitFor(() => {
    expect(within(rowOf('Ana')).getByText('Editor')).toBeTruthy();
  });
  expect(within(rowOf('Ana')).getByText('ana@example.com')).toBeTruthy();
  expect(within(rowOf('Ana')).getByText('Waiting to sync')).toBeTruthy();

  await profile(ana.id, 'Ana B.');
  await waitFor(() => {
    expect(rowOf('Ana B.')).toBeTruthy();
  });
});

test('without profile or stand-in: Unknown user', async () => {
  const [gone, missing] = [uuidv7(), uuidv7()];
  await profile(gone, 'Unknown user', { deletedAt: AT, email: null });
  await grant(gone, 'editor');
  await grant(missing, 'viewer');
  await open();
  await waitFor(() => {
    expect(within(people()).getAllByText('Unknown user')).toHaveLength(2);
  });
});

test('Waiting to sync and Not saved', async () => {
  const [ben, cara] = [uuidv7(), uuidv7()];
  await profile(ben, 'Ben');
  await profile(cara, 'Cara');
  await grant(ben, 'editor', { syncState: 'pending' });
  await grant(cara, 'viewer', { syncState: 'conflict', conflictReason: 'invalid' });
  await open();
  await waitFor(() => {
    expect(within(rowOf('Ben')).getByText('Waiting to sync')).toBeTruthy();
  });
  expect(within(rowOf('Cara')).getByText('Not saved')).toBeTruthy();
});
