import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { fakeSupabase } from '../test/fake-supabase';
import { renderApp, testDatabase } from '../test/render-app';
import {
  copyHolding,
  putDocument,
  putGrant,
  putRefusedEdits,
  putRejectedRename,
} from '../test/seed';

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

const AT = '2026-12-01T09:00:00.000Z';

/** A synced document of the user's own, with a rejected rename. */
async function withRejectedRename(title: string): Promise<Uuid> {
  const { id } = await putDocument(db, { title });
  await putGrant(db, id, userId, 'owner');
  await putRejectedRename(db, id, 'Mine');
  return id;
}

/** Documents the lists show in this order; the server rejected the create of `rejected`. */
async function withRejectedCreate(titles: string[], rejected: string): Promise<Uuid> {
  let found = '';
  for (const [age, title] of titles.entries()) {
    const id = await createDocument(db, { title });
    // A second apart: documents created in the same millisecond have no set order.
    const createdAt = new Date(Date.UTC(2026, 11, 1) - age * 1000).toISOString();
    await db.documents.update(id, { createdAt });
    if (title !== rejected) continue;
    found = id;
    await db.documents.update(id, { syncState: 'conflict', conflictReason: 'invalid' });
  }
  await db.outbox.clear();
  return found;
}

const badge = () => screen.findByRole('button', { name: 'Not saved: "B"' });
const noBadge = () =>
  waitFor(() => {
    expect(screen.queryByRole('button', { name: /^Not saved/ })).toBeNull();
  });
const more = (title: string) =>
  screen.findByRole('button', { name: `More actions for "${title}"` });
/** The titles the list shows. */
const shown = () =>
  screen
    .queryAllByRole('button', { name: /^More actions for/ })
    .map((button) => /"(.*)"/.exec(button.getAttribute('aria-label') ?? '')?.[1]);

/** Opens the dialog from the badge, focusing it as a browser's click does. */
async function openDialog() {
  const button = await badge();
  button.focus();
  fireEvent.click(button);
  return screen.findByRole('dialog');
}

async function discard() {
  await openDialog();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  const asked = await screen.findByRole('alertdialog', { name: 'Discard "B"?' });
  fireEvent.click(within(asked).getByRole('button', { name: 'Discard' }));
}

test.each(['/', '/recent', '/starred', '/shared', '/archived', '/trash'])(
  'the badge is in every list: %s',
  async (path) => {
    const { id } = await putDocument(db, {
      title: 'B',
      deletedAt: path === '/trash' ? AT : null,
    });
    await putGrant(db, id, userId, path === '/shared' ? 'editor' : 'owner');
    await db.documentUserState.put({
      userId,
      documentId: id,
      starred: true,
      starredChangedAt: AT,
      archived: path === '/archived',
      archivedChangedAt: AT,
      lastOpenedAt: AT,
      changeSeq: 1,
      syncState: 'synced',
    });
    await putRejectedRename(db, id, 'Mine');
    renderApp(db, path);

    expect((await badge()).textContent).toBe('Not saved');
  },
);

test('it opens the dialog and not the document', async () => {
  await withRejectedRename('B');
  const { router } = renderApp(db, '/');
  await openDialog();
  expect(screen.getByRole('dialog', { name: 'Changes not saved to "B"' })).toBeTruthy();
  expect(router.state.location.pathname).toBe('/');
});

test('dismissing takes the badge away', async () => {
  await withRejectedRename('B');
  renderApp(db, '/');
  await openDialog();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

  await noBadge();
  expect(shown()).toEqual(['B']);
  expect(await screen.findByText('Dismissed')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'All documents' }));
});

test('retrying takes the badge away', async () => {
  await withRejectedCreate(['B'], 'B');
  renderApp(db, '/');
  await openDialog();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

  await noBadge();
  expect(await screen.findByText('Trying again')).toBeTruthy();
  fireEvent.click(await more('B'));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Open',
    'Share',
    'Star',
    'Archive',
    'Move to trash',
  ]);
});

test('discarding removes the row', async () => {
  const id = await withRejectedCreate(['C', 'B', 'A'], 'B');
  const { content } = renderApp(db, '/');
  const close = vi.spyOn(content.manager, 'discard');
  const remove = vi.spyOn(db.documents, 'delete');
  await discard();

  await waitFor(() => {
    expect(shown()).toEqual(['C', 'A']);
  });
  expect(await db.documents.get(id)).toBeUndefined();
  expect(content.calls).toContain(`discard:${id}`);
  // Closed before its rows go: an open document would write its content back.
  expect(close.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]!);
  expect(await screen.findByText('Discarded "B"')).toBeTruthy();
  const next = await more('A');
  await waitFor(() => {
    expect(document.activeElement).toBe(next);
  });
});

test('a failed discard says so', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await withRejectedCreate(['B'], 'B');
  renderApp(db, '/');
  await badge();
  vi.spyOn(db.documents, 'delete').mockRejectedValueOnce(new Error('disk full'));
  await discard();

  expect((await screen.findByRole('alert')).textContent).toBe('Couldn\'t discard "B". Try again.');
  expect(warn).toHaveBeenCalled();
  expect(await badge()).toBeTruthy();
});

test("a discard that comes too late says nothing and keeps the document's content open", async () => {
  const id = await withRejectedCreate(['B'], 'B');
  const { content } = renderApp(db, '/');
  await openDialog();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  const asked = await screen.findByRole('alertdialog');
  // Another tab's Retry has landed, but this list hasn't heard of it yet.
  const row = await db.documents.get(id);
  vi.spyOn(db.documents, 'get').mockResolvedValue({ ...row!, syncState: 'pending' });
  fireEvent.click(within(asked).getByRole('button', { name: 'Discard' }));

  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(shown()).toEqual(['B']);
  expect(screen.queryByText('Discarded "B"')).toBeNull();
  expect(content.calls).not.toContain(`discard:${id}`);
});

test('on a phone the badge is there too', async () => {
  installMatchMedia(false, 375);
  await withRejectedRename('B');
  renderApp(db, '/');
  expect(await badge()).toBeTruthy();
});

test('saving refused edits opens the new document', async () => {
  const { id } = await putDocument(db, { title: 'B' });
  await putGrant(db, id, userId, 'viewer');
  await putRefusedEdits(db, id, { copy: copyHolding('my edits') });
  const supabase = fakeSupabase();
  supabase.rpc.mockImplementation(((name: string) =>
    Promise.resolve({ data: name === 'authorize_copy' ? true : [], error: null })) as never);
  const { router } = renderApp(db, '/', supabase);
  await openDialog();
  fireEvent.click(screen.getByRole('button', { name: 'Save as a new document' }));

  const area = await screen.findByRole('textbox', { name: 'Copy of B' });
  await waitFor(() => {
    expect(area.textContent).toBe('my edits');
  });
  expect(router.state.location.pathname).not.toBe(`/documents/${id}`);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('signed out, refused edits can only be discarded', async () => {
  const { id } = await putDocument(db, { title: 'B' });
  await putGrant(db, id, userId, 'viewer');
  await putRefusedEdits(db, id, { copy: copyHolding('my edits') });
  const { sessionStatus } = renderApp(db, '/');
  sessionStatus.setState({ hasSession: false });
  const dialog = await openDialog();
  expect(within(dialog).getByText('Sign in again to save this')).toBeTruthy();
});
