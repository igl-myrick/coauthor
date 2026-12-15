import 'fake-indexeddb/auto';
import { uuidv7, type InviteRow, type ProfileSearchRow, type Uuid } from '@coauthor/shared';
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
  await db.profiles.put({
    id: userId,
    displayName: 'Me',
    avatarUrl: null,
    email: 'me@example.com',
    createdAt: '2026-12-01T12:00:00Z',
    updatedAt: '2026-12-01T12:00:00Z',
    changeSeq: 1,
    deletedAt: null,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  await db.delete();
});

const ana: ProfileSearchRow = {
  id: uuidv7(),
  display_name: 'Ana',
  email: 'ana@example.com',
  avatar_url: null,
};

const DAY = 24 * 60 * 60 * 1000;
const inviteFor = (email: string, days = 30): InviteRow => ({
  id: uuidv7(),
  resource_type: 'document',
  resource_id: documentId,
  email,
  role: 'editor',
  invited_by: userId,
  created_at: new Date(Date.now() - DAY).toISOString(),
  expires_at: new Date(Date.now() + days * DAY).toISOString(),
  accepted_at: null,
  accepted_by: null,
  revoked_at: null,
});

type Answer = (args: Record<string, unknown>) => unknown;

/** The app with the share dialog open. `rpcs` answers by name; by default no one is found. */
async function open(rpcs: Record<string, Answer> = {}) {
  const answers: Record<string, Answer> = {
    search_profiles: () => [],
    list_invites: () => [],
    create_invite: () => ({ kind: 'invite', invite_id: uuidv7() }),
    ...rpcs,
  };
  const supabase = fakeSupabase();
  supabase.rpc.mockImplementation(((name: string, args: Record<string, unknown>) => {
    try {
      return Promise.resolve(answers[name]?.(args) ?? null).then((data) => ({ data, error: null }));
    } catch (error) {
      return Promise.resolve({ data: null, error });
    }
  }) as never);
  const app = renderApp(db, '/', supabase);
  act(() => {
    app.uiStore.getState().openShare(documentId);
  });
  await screen.findByRole('dialog', { name: 'Share "Notes"' });
  const calls = (name: string) =>
    (supabase.rpc.mock.calls as unknown as [string, Record<string, unknown>][])
      .filter(([called]) => called === name)
      .map(([, args]) => args);
  return { ...app, calls };
}

const field = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Add people' });
const type = (text: string) => {
  fireEvent.change(field(), { target: { value: text } });
};
const inviteButton = (email: string) => screen.findByRole('button', { name: `Invite ${email}` });
async function inviteAs(email: string, role: string) {
  fireEvent.click(await inviteButton(email));
  fireEvent.click(await screen.findByRole('menuitem', { name: `Invite as ${role}` }));
}
const noOneFound = () =>
  screen.findByText('No one found. To share with someone new, type their full email address.');

test('a complete email with no account offers Invite with the three roles', async () => {
  await open();
  type('ana@example.com');
  fireEvent.click(await inviteButton('ana@example.com'));
  const row = screen.getByRole('list', { name: 'Search results' });
  expect(within(row).getByText('ana@example.com')).toBeTruthy();
  expect(within(row).getByText('No account yet')).toBeTruthy();
  const menu = await screen.findByRole('menu', { name: 'Invite ana@example.com as' });
  expect(
    within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent),
  ).toEqual(['Invite as editor', 'Invite as commenter', 'Invite as viewer']);
});

test('a partial email does not', async () => {
  await open();
  type('ana@exam');
  expect(await noOneFound()).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Invite/ })).toBeNull();
});

test('an exact match in another case offers Add, not Invite', async () => {
  await open({ search_profiles: () => [ana] });
  type('ANA@example.com');
  expect(await screen.findByRole('button', { name: 'Add Ana' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Invite/ })).toBeNull();
});

test('partial matches come before the invite row', async () => {
  await open({ search_profiles: () => [{ ...ana, email: 'joana@example.com' }] });
  type('ana@example.com');
  await inviteButton('ana@example.com');
  const rows = within(screen.getByRole('list', { name: 'Search results' })).getAllByRole(
    'listitem',
  );
  expect(rows).toHaveLength(2);
  expect(within(rows[0] as HTMLElement).getByRole('button', { name: 'Add Ana' })).toBeTruthy();
  expect(within(rows[1] as HTMLElement).getByText('No account yet')).toBeTruthy();
});

test('the invite row goes while results are stale', async () => {
  await open();
  type('ana@example.com');
  await inviteButton('ana@example.com');
  type('ana@example.com.au');
  expect(screen.queryByRole('button', { name: /^Invite/ })).toBeNull();
  expect(await inviteButton('ana@example.com.au')).toBeTruthy();
});

test("the owner's own address says so", async () => {
  await open();
  type('Me@Example.com');
  expect(await screen.findByText("That's your own email address.")).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Invite/ })).toBeNull();
});

test('an address already invited shows Invited; an expired one offers Invite', async () => {
  await open({
    list_invites: () => [inviteFor('ana@example.com'), inviteFor('cy@example.com', -1)],
  });
  type('Ana@example.com');
  const results = await screen.findByRole('list', { name: 'Search results' });
  expect(await within(results).findByText('Invited')).toBeTruthy();
  expect(within(results).queryByRole('button')).toBeNull();
  type('cy@example.com');
  expect(await inviteButton('cy@example.com')).toBeTruthy();
});

test('inviting calls create_invite, clears the field, keeps focus in it and announces', async () => {
  const { calls } = await open();
  type(' Ana@Example.com ');
  await inviteAs('Ana@Example.com', 'commenter');
  expect(await screen.findByText('Invited Ana@Example.com as commenter')).toBeTruthy();
  expect(calls('create_invite')).toEqual([
    { p_resource_id: documentId, p_email: 'Ana@Example.com', p_role: 'commenter' },
  ]);
  expect(field().value).toBe('');
  expect(document.activeElement).toBe(field());
});

test('a second choice while inviting sends nothing more', async () => {
  const { calls } = await open();
  type('ana@example.com');
  const invite = await inviteButton('ana@example.com');
  for (const role of ['editor', 'viewer']) {
    fireEvent.click(invite);
    fireEvent.click(screen.getByRole('menuitem', { name: `Invite as ${role}` }));
  }
  await screen.findByText('Invited ana@example.com as editor');
  expect(calls('create_invite')).toHaveLength(1);
});

test('an invite that finishes late leaves what the owner has typed since', async () => {
  let finish: (result: unknown) => void = () => undefined;
  const { calls } = await open({
    create_invite: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  type('ana@example.com');
  await inviteAs('ana@example.com', 'editor');
  type('ben@example.com');
  field().focus();

  // One at a time, and visibly so: a choice for Ben is never dropped without a word.
  const inviteBen = (await inviteButton('ben@example.com')) as HTMLButtonElement;
  expect(inviteBen.disabled).toBe(true);

  act(() => {
    finish({ kind: 'invite', invite_id: uuidv7() });
  });
  expect(await screen.findByText('Invited ana@example.com as editor')).toBeTruthy();
  expect(field().value).toBe('ben@example.com');
  expect(inviteBen.disabled).toBe(false);
  expect(calls('create_invite')).toHaveLength(1);
});

test('an invite that finishes late leaves focus where the owner moved it', async () => {
  let finish: (result: unknown) => void = () => undefined;
  await open({
    create_invite: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  type('ana@example.com');
  await inviteAs('ana@example.com', 'editor');
  const close = screen.getByRole('button', { name: 'Close' });
  close.focus();
  act(() => {
    finish({ kind: 'invite', invite_id: uuidv7() });
  });
  await waitFor(() => {
    expect(field().value).toBe('');
  });
  expect(document.activeElement).toBe(close);
});

test("inviting finishes when the list can't reload", async () => {
  let loads = 0;
  await open({ list_invites: () => (++loads === 1 ? [] : new Promise(() => undefined)) });
  await waitFor(() => {
    expect(loads).toBe(1);
  });
  type('ana@example.com');
  await inviteAs('ana@example.com', 'editor');
  await waitFor(() => {
    expect(field().value).toBe('');
  });
});

test('an address that turns out to have an account is announced as added', async () => {
  const { syncNow } = await open({ create_invite: () => ({ kind: 'grant', grant_id: uuidv7() }) });
  type('ana@example.com');
  await inviteAs('ana@example.com', 'viewer');
  expect(await screen.findByText('Added ana@example.com as viewer')).toBeTruthy();
  expect(syncNow).toHaveBeenCalledTimes(1);
});

test('a failed invite says why, keeps the text and keeps focus on Invite', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await open({
    create_invite: () => {
      throw new Error('not_found');
    },
  });
  type('ana@example.com');
  await inviteAs('ana@example.com', 'editor');
  expect((await screen.findByRole('alert')).textContent).toBe(
    "This document hasn't synced yet. Try again in a moment.",
  );
  expect(field().value).toBe('ana@example.com');
  expect(document.activeElement).toBe(await inviteButton('ana@example.com'));
});

test('adding someone from the search closes their pending invite', async () => {
  const old = inviteFor('ana@example.com', -1);
  const { calls } = await open({ search_profiles: () => [ana], list_invites: () => [old] });
  type('ana@example.com');
  fireEvent.click(await screen.findByRole('button', { name: 'Add Ana' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Add as editor' }));
  await waitFor(() => {
    expect(calls('revoke_invite')).toEqual([{ p_invite_id: old.id }]);
  });
  expect(calls('create_invite')).toHaveLength(0);
});
