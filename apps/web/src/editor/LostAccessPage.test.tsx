import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  clearLocalData,
  createDocument,
  purgeDocument,
  type DocumentRecord,
  type LocalDatabase,
} from '@coauthor/sync';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { fakeSupabase } from '../test/fake-supabase';
import { renderApp, testDatabase } from '../test/render-app';
import { putDocument, putGrant } from '../test/seed';

const AT = '2026-12-02T09:00:00.000Z';
const HEADING = 'You no longer have access to this document';
const NOT_HERE = "This document isn't on this device.";
const line = (title: string) =>
  `Your access to "${title}" has ended, or the document was deleted forever.`;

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

const path = (id: Uuid) => `/documents/${id}`;
const lostPage = () => screen.findByRole('heading', { level: 1, name: HEADING });
const editorArea = (name: string) => screen.findByRole('textbox', { name });
const backLink = () => screen.getByRole('link', { name: 'Back to documents' });

/** A document of someone else's that the user can edit. */
async function theirs(overrides: Partial<DocumentRecord> = {}): Promise<Uuid> {
  const { id } = await putDocument(db, { title: 'Theirs', ...overrides });
  await putGrant(db, id, uuidv7(), 'owner');
  await putGrant(db, id, userId, 'editor');
  return id;
}

/** The document and its grants go at once, as a sync removes them. */
const goes = (id: Uuid) =>
  act(() =>
    db.transaction('rw', [db.documents, db.accessGrants], async () => {
      await db.documents.delete(id);
      await db.accessGrants.where('[resourceType+resourceId]').equals(['document', id]).delete();
    }),
  );

/** Someone else's document, open in its editor. */
async function openTheirs(overrides: Partial<DocumentRecord> = {}, name = 'Theirs') {
  const id = await theirs(overrides);
  const app = renderApp(db, path(id));
  const area = await editorArea(name);
  return { id, area, ...app };
}

/** Which of `texts` were ever on screen from now on, however briefly. */
function watchFor(...texts: string[]) {
  const seen = new Set<string>();
  const look = () => {
    const shown = document.body.textContent;
    for (const text of texts) if (shown.includes(text)) seen.add(text);
  };
  const observer = new MutationObserver(look);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  return () => {
    look();
    observer.disconnect();
    return [...seen];
  };
}

test('it replaces an open document and takes focus', async () => {
  const { id, area } = await openTheirs();
  area.focus();
  await goes(id);

  const heading = await lostPage();
  expect(document.activeElement).toBe(heading);
  expect(screen.getByText(line('Theirs'))).toBeDefined();
  expect(backLink().getAttribute('href')).toBe('/');
  expect(screen.queryByRole('textbox', { name: 'Theirs' })).toBeNull();
});

test('focus elsewhere is left alone', async () => {
  const { id } = await openTheirs();
  const link = screen.getByRole('link', { name: 'Starred' });
  link.focus();
  await goes(id);

  await lostPage();
  expect(document.activeElement).toBe(link);
});

test('it replaces the Trash page', async () => {
  const id = await theirs({ deletedAt: AT });
  renderApp(db, path(id));
  const trashed = await screen.findByRole('heading', {
    level: 1,
    name: 'This document is in Trash',
  });
  trashed.focus();
  await goes(id);

  const heading = await lostPage();
  expect(document.activeElement).toBe(heading);
});

test('it names the document by its latest title', async () => {
  const { id } = await openTheirs();
  await act(() => db.documents.update(id, { title: 'Renamed' }));
  await editorArea('Renamed');
  await goes(id);

  await lostPage();
  expect(screen.getByText(line('Renamed'))).toBeDefined();
});

test('a document without a title', async () => {
  const { id } = await openTheirs({ title: '' }, 'Untitled document');
  await goes(id);

  await lostPage();
  expect(screen.getByText(line('Untitled document'))).toBeDefined();
});

test('an owner who deletes it forever is not told they lost access', async () => {
  const id = await createDocument(db, { title: 'Mine' });
  renderApp(db, path(id));
  await editorArea('Mine');
  const shown = watchFor(HEADING);
  await act(() => purgeDocument(db, id));

  await screen.findByText(NOT_HERE);
  expect(backLink().getAttribute('href')).toBe('/');
  expect(shown()).toEqual([]);
});

test('nor when their grant goes before the document', async () => {
  const id = await createDocument(db, { title: 'Mine' });
  renderApp(db, path(id));
  await screen.findByRole('textbox', { name: 'Title' });
  const shown = watchFor(HEADING);
  await act(() =>
    db.accessGrants.where('[resourceType+resourceId]').equals(['document', id]).delete(),
  );
  await waitFor(() => {
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
  });
  await act(() => db.documents.delete(id));

  await screen.findByText(NOT_HERE);
  expect(shown()).toEqual([]);
});

test('a document never seen here has a way back too', async () => {
  renderApp(db, path(uuidv7()));
  await screen.findByText(NOT_HERE);
  expect(backLink().getAttribute('href')).toBe('/');
});

test("another missing document doesn't take over the message", async () => {
  const { id, router } = await openTheirs();
  await goes(id);
  await lostPage();
  await act(() =>
    router.navigate({ to: '/documents/$documentId', params: { documentId: uuidv7() } }),
  );

  await screen.findByText(NOT_HERE);
  expect(screen.queryByText(HEADING)).toBeNull();
});

test('access coming back shows the document', async () => {
  const { id } = await openTheirs();
  await goes(id);
  await lostPage();
  await act(() => theirs({ id }));

  await editorArea('Theirs');
  expect(screen.queryByText(HEADING)).toBeNull();
});

test('on a phone it keeps the menu button', async () => {
  installMatchMedia(false, 375);
  const { id } = await openTheirs();
  await goes(id);

  await lostPage();
  expect(screen.getByRole('button', { name: 'Open navigation' })).toBeDefined();
});

test('signing out never shows it', async () => {
  const id = await theirs();
  const supabase = fakeSupabase();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  supabase.auth.signOut.mockImplementation(() => held.then(() => ({ error: null })));
  renderApp(db, path(id), supabase);
  await editorArea('Theirs');
  const shown = watchFor(HEADING, NOT_HERE);

  fireEvent.click(screen.getByRole('button', { name: /, Account$/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
  await waitFor(() => {
    expect(supabase.auth.signOut).toHaveBeenCalled();
  });
  // The device is empty, and the tab hasn't gone to sign-in yet.
  await waitFor(() => {
    expect(screen.queryByRole('textbox', { name: 'Theirs' })).toBeNull();
  });
  release();

  await screen.findByRole('button', { name: 'Continue with Google' });
  expect(shown()).toEqual([]);
});

test('signing out in another tab moves this one to sign-in, and never shows it', async () => {
  await openTheirs();
  const shown = watchFor(HEADING, NOT_HERE);
  // Only the database says so: this tab didn't ask to sign out.
  await act(() => clearLocalData(db, userId));

  await screen.findByRole('button', { name: 'Continue with Google' });
  expect(shown()).toEqual([]);
});

test('another account signing in is not told it lost what the last one had open', async () => {
  await openTheirs();
  const shown = watchFor(HEADING);
  await act(() => bindUser(db, uuidv7()));

  await screen.findByText(NOT_HERE);
  expect(shown()).toEqual([]);
});

test('nor when this tab has the new user before it hears that the document went', async () => {
  const { id, router } = await openTheirs();
  const shown = watchFor(HEADING);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const reads = vi.spyOn(db.documents, 'get').mockReturnValue(held as never);

  await act(() => bindUser(db, uuidv7()));
  await act(() => router.invalidate());
  await waitFor(() => {
    expect(reads).toHaveBeenCalledWith(id);
  });
  await act(async () => {
    release();
    await held;
  });

  await screen.findByText(NOT_HERE);
  expect(shown()).toEqual([]);
});
