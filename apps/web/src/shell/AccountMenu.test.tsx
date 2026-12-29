import 'fake-indexeddb/auto';
import {
  bindUser,
  createDocument,
  renameDocument,
  signedInUserId,
  type DocumentRecord,
  type LocalDatabase,
  type ProfileRecord,
} from '@coauthor/sync';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';
import { putDocument } from '../test/seed';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
});

afterEach(async () => {
  vi.restoreAllMocks();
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

// Signing out with documents at risk (sign-out design) --------------------------------------

const goOffline = () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
};

/** Opens the account menu and chooses Sign out. */
async function pressSignOut() {
  fireEvent.click(await screen.findByRole('button', { name: /, Account$/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
}

/** The app online with a session, and a rename waiting, so signing out waits. */
async function renderWaiting() {
  const { id } = await putDocument(db);
  await renameDocument(db, id, 'Renamed');
  const app = renderApp(db, '/');
  await screen.findByRole('button', { name: /, Account$/ });
  act(() => {
    app.sessionStatus.setState({ hasSession: true });
  });
  return app;
}

const signingOut = () => screen.findByText('Signing out…');
const press = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
};

test('sign-out names a document that is only here; Cancel keeps everything', async () => {
  goOffline();
  await createDocument(db, { title: 'Draft' });
  const { router, supabase, content } = renderApp(db, '/');

  await pressSignOut();

  const dialog = await screen.findByRole('alertdialog', { name: 'Sign out?' });
  expect(within(dialog).getByRole('listitem').textContent).toBe('Draft');
  expect(screen.queryByRole('menu')).toBeNull();
  press('Cancel');

  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(document.activeElement).toBe(accountButton());
  expect(router.state.location.pathname).toBe('/');
  expect(await db.documents.count()).toBe(1);
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
  expect(content.calls).toEqual([]);
  // It can be asked again.
  await pressSignOut();
  expect(await screen.findByRole('alertdialog')).toBeDefined();
});

test('sign-out names a document whose edits failed to save', async () => {
  goOffline();
  const { id } = await putDocument(db, { title: 'Trip plan' });
  const { content } = renderApp(db, '/');
  content.setUnsaved([id]);

  await pressSignOut();

  const dialog = await screen.findByRole('alertdialog', { name: 'Sign out?' });
  const list = within(dialog).getByRole('list', { name: /may not have uploaded/ });
  expect(within(list).getByRole('listitem').textContent).toBe('Trip plan');
});

test('confirming signs out and clears the device', async () => {
  goOffline();
  await createDocument(db, { title: 'Draft' });
  const { router } = renderApp(db, '/');
  await pressSignOut();
  await screen.findByRole('alertdialog');

  press('Sign out anyway');

  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeDefined();
  expect(router.state.location.pathname).toBe('/sign-in');
  expect(await db.documents.count()).toBe(0);
  expect(await signedInUserId(db)).toBeUndefined();
});

test('changes that sync in time are never asked about', async () => {
  const { router, syncNow, uploadNow } = await renderWaiting();
  await pressSignOut();

  expect((await signingOut()).closest('[role="status"]')).not.toBeNull();
  expect(syncNow).toHaveBeenCalledTimes(1);
  expect(uploadNow).toHaveBeenCalledTimes(1);
  // A second press does nothing.
  await pressSignOut();
  expect(screen.getByRole('menuitem', { name: 'Sign out' }).getAttribute('aria-disabled')).toBe(
    'true',
  );
  expect(syncNow).toHaveBeenCalledTimes(1);

  const dialogs: Element[] = [];
  const observer = new MutationObserver(() => {
    dialogs.push(...document.querySelectorAll('[role="alertdialog"]'));
  });
  observer.observe(document.body, { subtree: true, childList: true });
  await act(() => db.outbox.clear());

  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/sign-in');
  });
  observer.disconnect();
  expect(dialogs).toEqual([]);
});

test('with nothing at risk, "Signing out…" never shows', async () => {
  const seen: string[] = [];
  const observer = new MutationObserver(() => {
    if (document.body.textContent.includes('Signing out…')) seen.push('seen');
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  const { router } = renderApp(db, '/');
  await pressSignOut();
  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/sign-in');
  });
  observer.disconnect();
  expect(seen).toEqual([]);
});

test('a document at risk since the dialog opened is asked about too', async () => {
  goOffline();
  await createDocument(db, { title: 'First' });
  const { supabase } = renderApp(db, '/');
  await pressSignOut();
  await screen.findByRole('alertdialog');
  await act(() => createDocument(db, { title: 'Second' }));

  press('Sign out anyway');

  const second = await screen.findByText('Second', { selector: 'dialog *' });
  const items = within(second.closest('ul') as HTMLElement).getAllByRole('listitem');
  expect(items.map((item) => item.textContent)).toEqual(['First', 'Second']);
  expect(await db.documents.count()).toBe(2);
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});

/** What the server's refusal leaves behind: a copy set aside, or only a notice. */
const refuse = (documentId: Uuid, copy: Uint8Array | null) =>
  db.refusedEdits.add({
    id: uuidv7(),
    documentId,
    kind: 'content',
    role: 'viewer',
    refusedAt: new Date().toISOString(),
    copy,
    comments: 0,
  });

test('changes set aside while the dialog is open are asked about, in a document it names', async () => {
  goOffline();
  const { id } = await putDocument(db);
  await renameDocument(db, id, 'Trip plan');
  const { router, supabase } = renderApp(db, '/');
  await pressSignOut();
  await screen.findByRole('alertdialog');
  await act(() => refuse(id, new Uint8Array([0, 0])));

  press('Sign out anyway');

  expect(await screen.findByRole('list', { name: /set aside from this document/ })).toBeDefined();
  expect(await db.refusedEdits.count()).toBe(1);
  expect(supabase.auth.signOut).not.toHaveBeenCalled();

  press('Sign out anyway');
  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/sign-in');
  });
});

test('changes refused during the wait, with nothing kept, are told', async () => {
  const { router } = await renderWaiting();
  const [document] = await db.documents.toArray();
  await pressSignOut();
  await signingOut();
  await act(async () => {
    await refuse((document as DocumentRecord).id, null);
    await db.outbox.clear();
  });

  const list = await screen.findByRole('list', { name: /couldn't be saved/ });
  expect(within(list).getByRole('listitem').textContent).toBe('Renamed');
  expect(await signedInUserId(db)).toBe(userId);

  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Sign out' }),
  );
  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/sign-in');
  });
});

test('changes refused while the dialog is open, with nothing kept, are told once', async () => {
  goOffline();
  const { id } = await putDocument(db);
  await renameDocument(db, id, 'Trip plan');
  const { router } = renderApp(db, '/');
  await pressSignOut();
  await screen.findByRole('alertdialog');
  await act(() => refuse(id, null));
  press('Sign out anyway');
  expect(await screen.findByRole('list', { name: /couldn't be saved/ })).toBeDefined();

  press('Cancel');
  await act(() => db.outbox.clear());
  await pressSignOut();

  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/sign-in');
  });
});

test('a notice from before is not asked about', async () => {
  const { id } = await putDocument(db);
  await refuse(id, null);
  const { router } = renderApp(db, '/');

  await pressSignOut();

  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/sign-in');
  });
});

test('another tab switched accounts: the new account shows, and nothing of theirs is lost', async () => {
  goOffline();
  await createDocument(db, { title: 'Draft' });
  const { supabase, router } = renderApp(db, '/');
  await pressSignOut();
  await screen.findByRole('alertdialog');
  const next = uuidv7();
  await act(async () => {
    await db.syncMeta.put({ key: 'userId', value: next });
    await db.profiles.put(profile({ id: next, displayName: 'Cy' }));
  });

  press('Sign out anyway');

  expect(await screen.findByRole('button', { name: 'Cy, Account' })).toBeDefined();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(router.state.location.pathname).toBe('/');
  expect(await db.documents.count()).toBe(1);
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
  // The new account can sign out in turn.
  await pressSignOut();
  expect(await screen.findByRole('alertdialog')).toBeDefined();
});

// The new account's sign-in reaches this tab too, and re-runs the guards.
test('an open dialog goes when another account takes over the tab', async () => {
  goOffline();
  await createDocument(db, { title: 'Draft' });
  const { supabase, router } = renderApp(db, '/');
  await pressSignOut();
  await screen.findByRole('alertdialog');
  const next = uuidv7();
  await act(async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
    await bindUser(db, next);
    await db.profiles.put(profile({ id: next, displayName: 'Cy' }));
    await router.invalidate();
  });

  expect(await screen.findByRole('button', { name: 'Cy, Account' })).toBeDefined();
  // Confirming it would sign the new account out, over the old one's titles.
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(await signedInUserId(db)).toBe(next);
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});

test('another tab signed out while the dialog was open: confirming lands on sign-in', async () => {
  goOffline();
  await createDocument(db, { title: 'Draft' });
  const { router } = renderApp(db, '/');
  await pressSignOut();
  await screen.findByRole('alertdialog');
  await act(() => Promise.all(db.tables.map((table) => table.clear())));

  press('Sign out anyway');

  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/sign-in');
  });
});

test('a failure says so, and can be tried again', async () => {
  goOffline();
  const { content } = renderApp(db, '/');
  const pause = vi.spyOn(content.manager, 'pause').mockImplementationOnce(() => {
    throw new Error('broken');
  });
  await pressSignOut();
  expect((await screen.findByRole('alert')).textContent).toBe("Couldn't sign out. Try again.");
  expect(pause).toHaveBeenCalledTimes(1);
  await pressSignOut();
  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeDefined();
});

test('on a phone, closing the drawer stops a sign-out that is still waiting', async () => {
  installMatchMedia(false, 375);
  await putDocument(db);
  const id = await createDocument(db, { title: 'Draft' });
  const { sessionStatus, supabase } = renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));
  act(() => {
    sessionStatus.setState({ hasSession: true });
  });
  await pressSignOut();
  await signingOut();

  fireEvent.keyDown(accountButton(), { key: 'Escape' });
  expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  await act(async () => {
    await db.outbox.clear();
    await db.documents.update(id, { version: 1, changeSeq: 5 });
  });

  // Time for the reads and the clear a sign-out still running would make.
  for (let read = 0; read < 5; read++) await db.documents.count();
  expect(await signedInUserId(db)).toBe(userId);
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});

test('on a phone, Escape in the dialog leaves the drawer open', async () => {
  installMatchMedia(false, 375);
  goOffline();
  await createDocument(db, { title: 'Draft' });
  renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));
  await pressSignOut();
  const dialog = await screen.findByRole('alertdialog');

  // As a browser does it: the key first, then, unless that was prevented, the dialog's cancel.
  const goesOn = fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), {
    key: 'Escape',
  });
  expect(goesOn).toBe(true);
  expect(dialog.isConnected).toBe(true);
  fireEvent(dialog, new Event('cancel', { cancelable: true }));

  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Main' })).toBeDefined();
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
