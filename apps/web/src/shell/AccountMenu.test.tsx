import 'fake-indexeddb/auto';
import {
  bindUser,
  createDocument,
  signedInUserId,
  type LocalDatabase,
  type ProfileRecord,
} from '@coauthor/sync';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';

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

function profile(overrides: Partial<ProfileRecord> = {}): ProfileRecord {
  const now = new Date().toISOString();
  return {
    id: userId,
    displayName: 'Ada Lovelace',
    email: 'ada@example.com',
    avatarUrl: null,
    createdAt: now,
    updatedAt: now,
    changeSeq: 1,
    deletedAt: null,
    ...overrides,
  };
}

const accountButton = () => screen.getByRole('button', { name: /, Account$/ });
const popover = () => {
  const element = document.querySelector('.menu-popover');
  if (!(element instanceof HTMLElement)) throw new Error('menu is closed');
  return element;
};

test("shows the user's name and email", async () => {
  await db.profiles.put(profile());
  renderApp(db, '/');

  await waitFor(() => {
    expect(accountButton().textContent).toContain('Ada Lovelace');
  });
  fireEvent.click(accountButton());

  expect(within(popover()).getByText('Ada Lovelace')).toBeDefined();
  expect(within(popover()).getByText('ada@example.com')).toBeDefined();
});

test('falls back to "Your account" before the profile is pulled', async () => {
  renderApp(db, '/');

  expect((await screen.findByRole('button', { name: /, Account$/ })).textContent).toContain(
    'Your account',
  );
  fireEvent.click(accountButton());

  expect(within(popover()).getByText('Your account')).toBeDefined();
  expect(within(popover()).queryByText(/@/)).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeDefined();
});

test('a deleted profile shows the fallback', async () => {
  await db.profiles.put(profile({ deletedAt: new Date().toISOString() }));
  renderApp(db, '/');

  await screen.findByRole('button', { name: /, Account$/ });
  // Give the live query time to answer; the name must still not show.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(accountButton().textContent).toContain('Your account');
  expect(screen.queryByText('Ada Lovelace')).toBeNull();
});

test('the profile updates live', async () => {
  renderApp(db, '/');
  await screen.findByRole('button', { name: /, Account$/ });

  await act(() => db.profiles.put(profile()));

  await waitFor(() => {
    expect(accountButton().textContent).toContain('Ada Lovelace');
  });
});

test('Theme shows and changes the setting', async () => {
  renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: /, Account$/ }));

  expect(screen.getByRole('group', { name: 'Theme' })).toBeDefined();
  expect(screen.getByRole('menuitemradio', { name: 'Dark' }).getAttribute('aria-checked')).toBe(
    'true',
  );
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Light' }));

  expect(document.documentElement.dataset.theme).toBe('coauthor-light');
  fireEvent.click(accountButton());
  expect(screen.getByRole('menuitemradio', { name: 'Light' }).getAttribute('aria-checked')).toBe(
    'true',
  );
  expect(screen.getByRole('menuitemradio', { name: 'Match system' })).toBeDefined();
});

test('signs out, clears the device and shows sign-in', async () => {
  const { router, supabase } = renderApp(db, '/');

  fireEvent.click(await screen.findByRole('button', { name: /, Account$/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));

  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeDefined();
  expect(router.state.location.pathname).toBe('/sign-in');
  expect(await signedInUserId(db)).toBeUndefined();
  expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
});

test('a refused sign-out says how many changes wait', async () => {
  await createDocument(db, { title: 'Draft' });
  const { router, supabase } = renderApp(db, '/');

  fireEvent.click(await screen.findByRole('button', { name: /, Account$/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));

  expect((await screen.findByRole('alert')).textContent).toBe(
    "1 change hasn't synced yet. You can sign out once it has.",
  );
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(accountButton());
  expect(router.state.location.pathname).toBe('/');
  expect(await db.documents.count()).toBe(1);
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});

test('on a phone the account menu is in the drawer', async () => {
  installMatchMedia(false, 375);
  renderApp(db, '/');

  fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));
  fireEvent.click(accountButton());

  expect(popover().getAttribute('data-variant')).toBe('sheet');
});

test('Escape in the account menu closes the menu, not the drawer', async () => {
  installMatchMedia(false, 375);
  renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));
  fireEvent.click(accountButton());

  fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'Dark' }), { key: 'Escape' });

  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Main' })).toBeDefined();
});

test("the account button's name includes the words it shows", async () => {
  await db.profiles.put(profile());
  renderApp(db, '/');

  // WCAG 2.5.3: a voice-control user can say what they see.
  expect(await screen.findByRole('button', { name: 'Ada Lovelace, Account' })).toBeDefined();
});

test('collapsed, the account button is named Account', async () => {
  installMatchMedia(false, 900);
  await db.profiles.put(profile());
  renderApp(db, '/');
  await screen.findByRole('link', { name: 'All documents' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByRole('button', { name: 'Account' })).toBeDefined();
});
