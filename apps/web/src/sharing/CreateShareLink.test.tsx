import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { announcement, openShareLinks } from '../test/open-share-dialog';
import { testDatabase } from '../test/render-app';

let db: LocalDatabase;
let documentId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
  documentId = await createDocument(db, { title: 'Notes' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
  onlineManager.setOnline(true);
  await db.delete();
});

const URL_OF_NEW_LINK = `${window.location.origin}/share#new-token`;

const createLink = () => screen.findByRole<HTMLButtonElement>('button', { name: 'Create link' });
const create = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Create' });
const roleMenu = () => screen.getByRole('button', { name: /^Role for the link/ });
const expiryMenu = () => screen.getByRole('button', { name: /^When the link expires/ });
const copyButton = () => screen.findByRole('button', { name: 'Copy link' });
const linkField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'The new link' });

async function choose(menu: HTMLElement, label: string) {
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole('menuitemradio', { name: label }));
}
async function openForm() {
  fireEvent.click(await createLink());
}
async function makeLink() {
  await openForm();
  fireEvent.click(create());
  return copyButton();
}
function goOffline() {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
}
function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

test('Create link opens the form with Viewer and In 30 days, and focuses the role', async () => {
  await openShareLinks(db, documentId, []);
  await openForm();
  expect(roleMenu().textContent).toBe('Viewer');
  expect(expiryMenu().textContent).toBe('In 30 days');
  expect(document.activeElement).toBe(roleMenu());
  expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
});

test('Cancel brings the button back, focused', async () => {
  const { calls } = await openShareLinks(db, documentId, []);
  await openForm();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(await createLink());
  expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
  expect(calls('create_share_link')).toEqual([]);
});

test('creates with the chosen role and expiry', async () => {
  const { calls } = await openShareLinks(db, documentId, []);
  await openForm();
  await choose(roleMenu(), 'Editor');
  await choose(expiryMenu(), 'In 1 day');
  const before = Date.now();
  fireEvent.click(create());
  await copyButton();
  const [args] = calls('create_share_link');
  expect(args).toMatchObject({ p_resource_id: documentId, p_role: 'editor' });
  const expires = new Date(args?.['p_expires_at'] as string).getTime() - 24 * 60 * 60 * 1000;
  expect(expires).toBeGreaterThanOrEqual(before);
  expect(expires).toBeLessThanOrEqual(Date.now());
});

test('Never sends no expiry', async () => {
  const { calls } = await openShareLinks(db, documentId, []);
  await openForm();
  await choose(expiryMenu(), 'Never');
  fireEvent.click(create());
  await copyButton();
  expect(calls('create_share_link')).toEqual([{ p_resource_id: documentId, p_role: 'viewer' }]);
});

test('a second press while creating sends nothing more', async () => {
  let finish: (token: string) => void = () => undefined;
  const { calls } = await openShareLinks(db, documentId, [], {
    create_share_link: () => new Promise((resolve) => (finish = resolve)),
  });
  await openForm();
  fireEvent.click(create());
  fireEvent.click(create());
  expect(create().disabled).toBe(false);
  finish('new-token');
  await copyButton();
  expect(calls('create_share_link')).toHaveLength(1);
});

test('shows the link once, with Copy link focused', async () => {
  await openShareLinks(db, documentId, []);
  const copy = await makeLink();
  expect(linkField().value).toBe(URL_OF_NEW_LINK);
  expect(linkField().readOnly).toBe(true);
  expect(document.activeElement).toBe(copy);
  expect(screen.getByText("Copy it now. You won't be able to see it again.")).toBeTruthy();
  await waitFor(() => {
    expect(announcement()).toContain('Created a viewer link');
  });
});

test('a new link leaves focus where the owner has moved it', async () => {
  let finish: (token: string) => void = () => undefined;
  await openShareLinks(db, documentId, [], {
    create_share_link: () => new Promise((resolve) => (finish = resolve)),
  });
  await openForm();
  fireEvent.click(create());
  const search = screen.getByRole('searchbox', { name: 'Add people' });
  search.focus();
  finish('new-token');
  await copyButton();
  expect(document.activeElement).toBe(search);
});

test('Copy link copies the whole link and says Copied', async () => {
  const writeText = vi.fn(() => Promise.resolve());
  stubClipboard(writeText);
  await openShareLinks(db, documentId, []);
  const copy = await makeLink();
  fireEvent.click(copy);
  await waitFor(() => {
    expect(copy.textContent).toBe('Copied');
  });
  expect(writeText).toHaveBeenCalledWith(URL_OF_NEW_LINK);
  await waitFor(() => {
    expect(announcement()).toContain('Copied the link');
  });
});

test.each(['refused', 'missing'])('a %s clipboard selects the link to copy', async (kind) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  if (kind === 'refused') stubClipboard(() => Promise.reject(new Error('denied')));
  await openShareLinks(db, documentId, []);
  fireEvent.click(await makeLink());
  expect(await screen.findByText("Couldn't copy. Copy it from here.")).toBeTruthy();
  const field = linkField();
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, URL_OF_NEW_LINK.length]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('new-token');
});

test('Done discards the link', async () => {
  await openShareLinks(db, documentId, []);
  await makeLink();
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(document.activeElement).toBe(await createLink());
  expect(document.body.innerHTML).not.toContain('new-token');
});

test('closing the dialog discards the link', async () => {
  const { uiStore } = await openShareLinks(db, documentId, []);
  await makeLink();
  act(() => {
    uiStore.getState().closeShare();
  });
  act(() => {
    uiStore.getState().openShare(documentId);
  });
  await createLink();
  expect(screen.queryByRole('textbox', { name: 'The new link' })).toBeNull();
});

test.each([
  ['not_found', "This document hasn't synced yet. Try again in a moment."],
  ['invalid', "Couldn't create the link. Check this device's date and time, then try again."],
  ['Failed to fetch', "Couldn't create the link. Try again."],
])('a create that fails with %s says why and keeps the choices', async (reason, text) => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await openShareLinks(db, documentId, [], {
    create_share_link: () => {
      throw new Error(reason);
    },
  });
  await openForm();
  await choose(roleMenu(), 'Commenter');
  await choose(expiryMenu(), 'In 7 days');
  fireEvent.click(create());
  expect((await screen.findByRole('alert')).textContent).toBe(text);
  expect(roleMenu().textContent).toBe('Commenter');
  expect(expiryMenu().textContent).toBe('In 7 days');
});

test('offline, Create link is disabled', async () => {
  await openShareLinks(db, documentId, []);
  expect((await createLink()).disabled).toBe(false);
  goOffline();
  expect((await createLink()).disabled).toBe(true);
});

test('offline, Create is disabled, and a link just created can still be copied', async () => {
  stubClipboard(() => Promise.resolve());
  await openShareLinks(db, documentId, []);
  const copy = await makeLink();
  goOffline();
  fireEvent.click(copy);
  await waitFor(() => {
    expect(copy.textContent).toBe('Copied');
  });
  vi.restoreAllMocks();
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  await openForm();
  goOffline();
  expect(create().disabled).toBe(true);
});
