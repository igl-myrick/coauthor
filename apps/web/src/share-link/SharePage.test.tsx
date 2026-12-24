import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, renameDocument, signedInUserId, type LocalDatabase } from '@coauthor/sync';
import { AuthRetryableFetchError, type Session } from '@supabase/supabase-js';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { renderApp, testDatabase } from '../test/render-app';
import { putDocument, putGrant } from '../test/seed';

const TOKEN = 'a'.repeat(43);
const OTHER_TOKEN = 'b'.repeat(43);

let db: LocalDatabase;
let userId: Uuid;

beforeEach(() => {
  db = testDatabase();
  userId = uuidv7();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await db.delete();
});

const sessionOf = (id: Uuid, user: object = {}) =>
  ({
    user: {
      id,
      email: 'ben@example.com',
      user_metadata: { full_name: 'Ben Okafor' },
      ...user,
    },
  }) as unknown as Session;

type Answer = { data?: unknown; error?: object | null; status?: number };

/**
 * The app at `path`, for someone signed in (unless `signedIn` is false) whose session Supabase
 * holds. `redeem` answers `redeem_share_link`.
 */
async function open({
  path = `/share#${TOKEN}`,
  signedIn = true,
  session = sessionOf(userId),
  hasSession = true,
  redeem = () => ({ data: uuidv7() }),
}: {
  path?: string;
  signedIn?: boolean;
  session?: Session | null;
  hasSession?: boolean | null;
  redeem?: () => Answer | Promise<Answer>;
} = {}) {
  if (signedIn) await bindUser(db, userId);
  const supabase = fakeSupabase();
  const setSession = (next: Session | null) => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: next }, error: null });
  };
  setSession(session);
  supabase.rpc.mockImplementation((async (name: string) =>
    name === 'redeem_share_link'
      ? { data: null, error: null, status: 200, ...(await redeem()) }
      : { data: [], error: null, status: 200 }) as never);
  const app = renderApp(db, path, supabase);
  act(() => {
    app.sessionStatus.setState({ hasSession });
  });
  return {
    ...app,
    setSession,
    redeemed: () =>
      (supabase.rpc.mock.calls as unknown as [string, { p_token: string }][])
        .filter(([name]) => name === 'redeem_share_link')
        .map(([, args]) => args.p_token),
    path: () => app.router.state.location.pathname,
  };
}

const openButton = () => screen.findByRole<HTMLButtonElement>('button', { name: 'Open document' });
const press = async () => {
  fireEvent.click(await openButton());
};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
function setOnline(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
}
async function arrive(documentId: Uuid) {
  await putDocument(db, { id: documentId });
  await putGrant(db, documentId, userId, 'editor');
}

const INCOMPLETE = 'This link is incomplete. Check that you copied all of it.';
const OFFLINE = "You're offline. Connect to open this document.";

// Who is visiting ---------------------------------------------------------------------------

test.each(['/share', '/share#abc'])(
  '%s, with no whole token, says it is incomplete',
  async (path) => {
    const { redeemed } = await open({ path });
    expect(await screen.findByText(INCOMPLETE)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Open document' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to your documents' })).toBeDefined();
    expect(redeemed()).toEqual([]);
  },
);

test('a cut-off link replaces one already waiting', async () => {
  const { router, waitingLink } = await open();
  await openButton();
  await act(() => router.navigate({ to: '/', hash: '' }));
  await act(() => router.navigate({ to: '/share', hash: 'abc' }));
  expect(await screen.findByText(INCOMPLETE)).toBeDefined();
  expect(waitingLink.read()).toBeNull();
});

test('a cut-off link opened over a whole one does not open the whole one', async () => {
  const { router, waitingLink } = await open();
  await openButton();
  await act(() => router.navigate({ to: '/share', hash: 'abc' }));
  expect(await screen.findByText(INCOMPLETE)).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Open document' })).toBeNull();
  expect(waitingLink.read()).toBeNull();
});

test('a dead answer for an earlier link leaves the one that replaced it', async () => {
  let finish: (answer: Answer) => void = () => undefined;
  const { router, waitingLink } = await open({
    redeem: () => new Promise((resolve) => (finish = resolve)),
  });
  await press();
  await screen.findByText('Opening the document…');
  await settle();
  await act(() => router.navigate({ to: '/share', hash: OTHER_TOKEN }));
  act(() => {
    finish({ error: { message: 'not_found' } });
  });
  await settle();
  expect(await openButton()).toBeDefined();
  expect(waitingLink.read()).toBe(OTHER_TOKEN);
});

test('with no user on this device, goes to sign-in with the link kept', async () => {
  const { path, waitingLink } = await open({ signedIn: false, session: null, hasSession: false });
  expect(await screen.findByText('Sign in to open the shared document.')).toBeDefined();
  expect(path()).toBe('/sign-in');
  expect(waitingLink.read()).toBe(TOKEN);
});

test('offline, the document cannot be opened yet', async () => {
  setOnline(false);
  await open();
  expect((await openButton()).disabled).toBe(true);
  expect(screen.getByText(OFFLINE)).toBeDefined();
  setOnline(true);
  expect((await openButton()).disabled).toBe(false);
  expect(screen.queryByText(OFFLINE)).toBeNull();
});

test('until Supabase says whether there is a session, it is loading', async () => {
  const { sessionStatus } = await open({ hasSession: null });
  expect(await screen.findByText('Loading…')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Open document' })).toBeNull();
  act(() => {
    sessionStatus.setState({ hasSession: true });
  });
  expect(await openButton()).toBeDefined();
});

test('with an ended session, goes to sign-in with the link kept', async () => {
  const { path, waitingLink } = await open({ session: null, hasSession: false });
  await waitFor(() => {
    expect(path()).toBe('/sign-in');
  });
  expect(await screen.findByText('Sign in to open the shared document.')).toBeDefined();
  expect(waitingLink.read()).toBe(TOKEN);
});

test('signed in, names the account before anything is redeemed', async () => {
  const { redeemed, router, waitingLink } = await open();
  expect(await screen.findByText("You're signed in as Ben Okafor")).toBeDefined();
  expect(screen.getByText('ben@example.com')).toBeDefined();
  expect(
    screen.getByText(
      'Opening it adds the document to your list. People with access to it will see your name.',
    ),
  ).toBeDefined();
  await settle();
  expect(redeemed()).toEqual([]);
  // The token has left the address bar, and waits in the tab.
  expect(router.state.location.hash).toBe('');
  expect(waitingLink.read()).toBe(TOKEN);
});

test('another link in the same tab replaces the first', async () => {
  const { router, redeemed } = await open();
  await openButton();
  await act(() => router.navigate({ to: '/share', hash: OTHER_TOKEN }));
  await press();
  await waitFor(() => {
    expect(redeemed()).toEqual([OTHER_TOKEN]);
  });
});

test('offline with an ended session, shows the local profile; back online, recovers', async () => {
  setOnline(false);
  await bindUser(db, userId);
  await db.profiles.put({
    id: userId,
    displayName: 'Local Ben',
    email: 'local@example.com',
    avatarUrl: null,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    changeSeq: 1,
    deletedAt: null,
  });
  const { setSession, sessionStatus, path } = await open({ session: null, hasSession: false });
  expect(await screen.findByText("You're signed in as Local Ben")).toBeDefined();
  expect((await openButton()).disabled).toBe(true);
  expect(path()).toBe('/share');

  setSession(sessionOf(userId));
  setOnline(true);
  expect(await screen.findByText("You're signed in as Ben Okafor")).toBeDefined();
  expect((await openButton()).disabled).toBe(false);
  expect(sessionStatus.getState().hasSession).toBe(true);
});

test('back online with a session that really ended, goes to sign-in', async () => {
  setOnline(false);
  const { path } = await open({ session: null, hasSession: false });
  await openButton();
  setOnline(true);
  await waitFor(() => {
    expect(path()).toBe('/sign-in');
  });
});

/** What Supabase answers for a while after a token refresh that couldn't reach it. */
const unreachable = {
  data: { session: null },
  error: new AuthRetryableFetchError('Failed to fetch', 0),
} as never;

test('back online before Supabase can be reached, keeps asking, then carries on as signed in', async () => {
  setOnline(false);
  const { supabase, setSession, path, onSessionBack } = await open({
    session: null,
    hasSession: false,
  });
  await openButton();
  supabase.auth.getSession.mockResolvedValue(unreachable);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  setOnline(true);
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(path()).toBe('/share');
  expect(screen.getByText('Reconnecting…')).toBeDefined();
  expect(onSessionBack).not.toHaveBeenCalled();

  setSession(sessionOf(userId));
  await act(() => vi.advanceTimersByTimeAsync(6_000));
  vi.useRealTimers();
  expect((await openButton()).disabled).toBe(false);
  expect(screen.getByText("You're signed in as Ben Okafor")).toBeDefined();
  expect(onSessionBack).toHaveBeenCalledExactlyOnceWith(userId);
});

test('a token that expired offline while the app was running is asked about again', async () => {
  const { supabase, setSession, sessionStatus } = await open({ hasSession: null });
  await screen.findByText('Loading…');
  supabase.auth.getSession.mockResolvedValue(unreachable);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  act(() => {
    sessionStatus.setState({ hasSession: true });
  });
  await act(() => vi.advanceTimersByTimeAsync(6_000));
  expect(screen.getByText('Loading…')).toBeDefined();
  setSession(sessionOf(userId));
  await act(() => vi.advanceTimersByTimeAsync(6_000));
  vi.useRealTimers();
  expect(await screen.findByText("You're signed in as Ben Okafor")).toBeDefined();
});

test.each([
  ["can't be reached", () => Promise.resolve(unreachable)],
  ['throws', () => Promise.reject(new Error('storage failed'))],
])('when Supabase %s at the press, it can be pressed again', async (_, answer) => {
  const { supabase, redeemed, path } = await open();
  await openButton();
  supabase.auth.getSession.mockImplementationOnce(answer);
  await press();
  expect((await screen.findByRole('alert')).textContent).toBe(
    "Couldn't open the document. Try again.",
  );
  expect(path()).toBe('/share');
  await press();
  await waitFor(() => {
    expect(redeemed()).toEqual([TOKEN]);
  });
});

test('Go to your documents forgets the link', async () => {
  const { path, waitingLink } = await open();
  await openButton();
  fireEvent.click(screen.getByRole('link', { name: 'Go to your documents' }));
  await waitFor(() => {
    expect(path()).toBe('/');
  });
  expect(waitingLink.read()).toBeNull();
});

test('opening your documents in another tab keeps the link in this one', async () => {
  const { path, waitingLink } = await open();
  await openButton();
  fireEvent.click(screen.getByRole('link', { name: 'Go to your documents' }), { ctrlKey: true });
  expect(waitingLink.read()).toBe(TOKEN);
  expect(path()).toBe('/share');
});

// The account -------------------------------------------------------------------------------

test.each([
  [{ full_name: 'Full', name: 'Name', user_name: 'user' }, "You're signed in as Full"],
  [{ full_name: '', name: 'Name', user_name: 'user' }, "You're signed in as Name"],
  [{ user_name: 'user' }, "You're signed in as user"],
  [{}, "You're signed in as ben@example.com"],
])('the name is the one the profile will have: %o', async (user_metadata, text) => {
  await open({ session: sessionOf(userId, { user_metadata }) });
  expect(await screen.findByText(text)).toBeDefined();
  expect(screen.getAllByText(/ben@example\.com/)).toHaveLength(1);
});

test("while the session isn't the device's user's, it is loading", async () => {
  await open({ session: sessionOf(uuidv7()) });
  expect(await screen.findByText('Loading…')).toBeDefined();
  await settle();
  expect(screen.queryByRole('button', { name: 'Open document' })).toBeNull();
});

test("an account switched in another tab isn't given access", async () => {
  const { setSession, redeemed } = await open();
  await openButton();
  const other = uuidv7();
  setSession(sessionOf(other, { email: 'cy@example.com', user_metadata: { name: 'Cy' } }));
  await db.syncMeta.put({ key: 'userId', value: other });
  await press();
  // It asks again, naming the account that would now get access.
  expect(await screen.findByText("You're signed in as Cy")).toBeDefined();
  expect(redeemed()).toEqual([]);
});

test('Sign out and use another account keeps the link and asks for an account', async () => {
  const { path, waitingLink, supabase } = await open();
  await openButton();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out and use another account' }));
  await waitFor(() => {
    expect(path()).toBe('/sign-in');
  });
  expect(supabase.auth.signOut).toHaveBeenCalled();
  expect(await signedInUserId(db)).toBeUndefined();
  expect(waitingLink.read()).toBe(TOKEN);
  expect(waitingLink.asksForAccount()).toBe(true);
});

test('signing out names what it would lose, and asks', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await bindUser(db, userId);
  const { id } = await putDocument(db);
  await putGrant(db, id, userId, 'owner');
  await renameDocument(db, id, 'Renamed');
  const { path, waitingLink } = await open();
  await openButton();
  const signOut = () =>
    screen.getByRole<HTMLButtonElement>('button', { name: 'Sign out and use another account' });
  signOut().focus();
  fireEvent.click(signOut());
  const dialog = await screen.findByRole('alertdialog', { name: 'Sign out and lose changes?' });
  expect(within(dialog).getByRole('listitem').textContent).toBe('Renamed');

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(path()).toBe('/share');
  expect(document.activeElement).toBe(signOut());
  expect(signOut().getAttribute('aria-disabled')).toBe('false');
  expect(await signedInUserId(db)).toBe(userId);

  fireEvent.click(signOut());
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
  await waitFor(() => {
    expect(path()).toBe('/sign-in');
  });
  expect(waitingLink.read()).toBe(TOKEN);
});

test('signing out says so while changes upload', async () => {
  await bindUser(db, userId);
  const { id } = await putDocument(db);
  await putGrant(db, id, userId, 'owner');
  await renameDocument(db, id, 'Renamed');
  const { path } = await open();
  await openButton();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out and use another account' }));
  expect((await screen.findByText('Signing out…')).closest('[role="status"]')).not.toBeNull();
  // Not `disabled`, which would drop the focus the dialog gives back.
  const button = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Sign out and use another account',
  });
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(button.disabled).toBe(false);
  await act(() => db.outbox.clear());
  await waitFor(() => {
    expect(path()).toBe('/sign-in');
  });
});

// Opening -----------------------------------------------------------------------------------

test('two presses redeem once', async () => {
  let finish: (answer: Answer) => void = () => undefined;
  const { redeemed } = await open({ redeem: () => new Promise((resolve) => (finish = resolve)) });
  await press();
  await press();
  expect(await screen.findByText('Opening the document…')).toBeDefined();
  await waitFor(() => {
    expect(redeemed()).toEqual([TOKEN]);
  });
  act(() => {
    finish({ data: uuidv7() });
  });
  await settle();
  await press();
  await settle();
  expect(redeemed()).toEqual([TOKEN]);
});

test('waits for the document and the grant, keeps the link until then, and replaces the page', async () => {
  const documentId = uuidv7();
  const { path, router, syncNow, waitingLink } = await open({
    path: '/',
    redeem: () => ({ data: documentId }),
  });
  await screen.findByRole('heading', { name: 'All documents' });
  await act(() => router.navigate({ to: '/share', hash: TOKEN }));
  await press();
  await waitFor(() => {
    expect(syncNow).toHaveBeenCalledTimes(1);
  });

  await act(() => putDocument(db, { id: documentId }));
  await settle();
  expect(path()).toBe('/share');
  expect(waitingLink.read()).toBe(TOKEN);

  await act(() => putGrant(db, documentId, userId, 'editor'));
  await waitFor(() => {
    expect(path()).toBe(`/documents/${documentId}`);
  });
  expect(waitingLink.read()).toBeNull();

  act(() => {
    router.history.back();
  });
  await waitFor(() => {
    expect(path()).toBe('/');
  });
});

test('someone who already has the document goes straight there', async () => {
  const documentId = uuidv7();
  await arrive(documentId);
  const { path } = await open({ redeem: () => ({ data: documentId }) });
  await press();
  await waitFor(() => {
    expect(path()).toBe(`/documents/${documentId}`);
  });
});

test('after 10 seconds says it is taking longer, and keeps waiting', async () => {
  const SLOW =
    "This is taking longer than usual. The document will appear in your list when it's ready.";
  const documentId = uuidv7();
  const { path, syncNow } = await open({ redeem: () => ({ data: documentId }) });
  const button = await openButton();
  // From here, nothing may wait with Testing Library: it polls with these timers.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.click(button);
  await vi.waitFor(() => {
    expect(syncNow).toHaveBeenCalled();
  });
  await act(() => vi.advanceTimersByTimeAsync(9_900));
  expect(screen.queryByText(SLOW)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(screen.getByText(SLOW)).toBeDefined();
  vi.useRealTimers();
  await act(() => arrive(documentId));
  await waitFor(() => {
    expect(path()).toBe(`/documents/${documentId}`);
  });
});

const DEAD =
  "This link doesn't work. It may have been revoked or expired. Ask the person who sent it for a new one.";

test.each(['not_found', 'purged'])('a link that is %s is dead, for good', async (message) => {
  const { router, waitingLink } = await open({ redeem: () => ({ error: { message } }) });
  await press();
  expect((await screen.findByRole('alert')).textContent).toBe(DEAD);
  expect(screen.queryByRole('button', { name: 'Open document' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Go to your documents' })).toBeDefined();
  expect(waitingLink.read()).toBeNull();
  // A sign-in event re-runs the guards: the message stays what it was.
  await act(() => router.invalidate());
  expect(screen.getByRole('alert').textContent).toBe(DEAD);
});

test.each([
  [
    'trashed',
    "This document is in Trash, so it can't be opened. Ask its owner to restore it, then try again.",
  ],
  ['boom', "Couldn't open the document. Try again."],
])('a link that fails with %s can be tried again', async (message, text) => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { redeemed, waitingLink } = await open({ redeem: () => ({ error: { message } }) });
  await press();
  expect((await screen.findByRole('alert')).textContent).toBe(text);
  expect(screen.queryByText('Opening the document…')).toBeNull();
  expect(waitingLink.read()).toBe(TOKEN);
  await press();
  await waitFor(() => {
    expect(redeemed()).toEqual([TOKEN, TOKEN]);
  });
});

test('a refused session goes to sign-in and stays there', async () => {
  // Supabase still holds the session it was refused with.
  const { path, waitingLink, sessionStatus } = await open({
    redeem: () => ({ error: { message: 'JWT expired', code: 'PGRST303' }, status: 401 }),
  });
  await press();
  await waitFor(() => {
    expect(path()).toBe('/sign-in');
  });
  await settle();
  expect(path()).toBe('/sign-in');
  expect(sessionStatus.getState().hasSession).toBe(false);
  expect(waitingLink.read()).toBe(TOKEN);
  expect(screen.getByText('Sign in to open the shared document.')).toBeDefined();
});
