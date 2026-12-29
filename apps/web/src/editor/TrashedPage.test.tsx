import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, type DocumentRecord, type LocalDatabase } from '@coauthor/sync';
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { renderApp, testDatabase } from '../test/render-app';
import { putDocument, putGrant, putRefusedEdits } from '../test/seed';

const AT = '2026-12-02T09:00:00.000Z';

let db: LocalDatabase;
let userId: Uuid;
let owner: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  owner = uuidv7();
  await bindUser(db, userId);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

const path = (id: Uuid) => `/documents/${id}`;
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const trash = (id: Uuid) => act(() => db.documents.update(id, { deletedAt: AT, deletedBy: owner }));

/** A document of someone else's that the user can edit. */
async function theirs(overrides: Partial<DocumentRecord> = {}): Promise<Uuid> {
  const { id } = await putDocument(db, { title: 'Theirs', ...overrides });
  await putGrant(db, id, owner, 'owner');
  await putGrant(db, id, userId, 'editor');
  return id;
}

async function ownerProfile(deletedAt: string | null = null) {
  await db.profiles.put({
    id: owner,
    displayName: 'Ana Silva',
    email: 'ana@example.com',
    avatarUrl: null,
    createdAt: AT,
    updatedAt: AT,
    changeSeq: 1,
    deletedAt,
  });
}

/** Opens the document live, and waits for its editor. */
async function openLive() {
  const id = await theirs();
  await ownerProfile();
  const { content } = renderApp(db, path(id));
  const area = await screen.findByRole('textbox', { name: 'Theirs' });
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });
  return { id, content, area };
}

test('names who trashed it', async () => {
  const id = await theirs({ deletedAt: AT, deletedBy: owner });
  await ownerProfile();
  renderApp(db, path(id));

  expect(await heading('Moved to trash by Ana Silva')).toBeDefined();
  expect(screen.getByText('"Theirs" is in Trash. Only its owner can restore it.')).toBeDefined();
  expect(screen.getByRole('link', { name: 'Back to documents' }).getAttribute('href')).toBe('/');
  expect(screen.queryByRole('textbox', { name: 'Theirs' })).toBeNull();
});

const UNSAVED =
  "You have unsaved changes to it on this device. If it's restored, you can save them as a new document.";

test('says when changes are set aside, as soon as it shows', async () => {
  const id = await theirs({ deletedAt: AT, deletedBy: owner });
  await ownerProfile();
  await putRefusedEdits(db, id, { copy: new Uint8Array([0, 0]) });
  renderApp(db, path(id));

  await heading('Moved to trash by Ana Silva');
  expect(screen.getByText(UNSAVED)).toBeDefined();
});

test('nothing shows until it knows whether changes are set aside', async () => {
  const id = await theirs({ deletedAt: AT, deletedBy: owner });
  await ownerProfile();
  const edits = await putRefusedEdits(db, id, { copy: new Uint8Array([0, 0]) });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const reading = vi.spyOn(db.refusedEdits, 'where').mockReturnValue({
    equals: () => ({ sortBy: () => held.then(() => [edits]) }),
  } as never);
  const naming = vi.spyOn(db.profiles, 'get');
  renderApp(db, path(id));
  await waitFor(() => {
    expect(reading).toHaveBeenCalled();
    expect(naming).toHaveBeenCalledWith(owner);
  });
  // The name is in, so without the wait the page would show.
  await act(async () => {
    await naming.mock.results[0]!.value;
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.queryByRole('heading', { level: 1 })).toBeNull();

  release();
  await heading('Moved to trash by Ana Silva');
  expect(screen.getByText(UNSAVED)).toBeDefined();
});

test('a notice alone, or changes set aside from another document, say nothing here', async () => {
  const id = await theirs({ deletedAt: AT, deletedBy: owner });
  await ownerProfile();
  await putRefusedEdits(db, id);
  await putRefusedEdits(db, await theirs(), { copy: new Uint8Array([0, 0]) });
  renderApp(db, path(id));

  await heading('Moved to trash by Ana Silva');
  expect(screen.queryByText(/unsaved changes/)).toBeNull();
});

test.each([
  ['a profile this device lacks', false],
  ['a deleted account', true],
])("%s isn't named", async (_label, stored) => {
  const id = await theirs({ deletedAt: AT, deletedBy: owner });
  if (stored) await ownerProfile(AT);
  renderApp(db, path(id));
  expect(await heading('This document is in Trash')).toBeDefined();
});

test('it replaces an open document and takes focus', async () => {
  const { id, area } = await openLive();
  area.focus();
  await trash(id);

  const title = await heading('Moved to trash by Ana Silva');
  expect(screen.queryByRole('textbox', { name: 'Theirs' })).toBeNull();
  await waitFor(() => {
    expect(document.activeElement).toBe(title);
  });
});

test('focus elsewhere is left alone', async () => {
  const { id } = await openLive();
  const link = screen.getByRole('link', { name: 'Starred' });
  link.focus();
  await trash(id);

  await heading('Moved to trash by Ana Silva');
  expect(document.activeElement).toBe(link);
});

test('a restore brings the document back', async () => {
  const { id, content } = await openLive();
  await trash(id);
  await heading('Moved to trash by Ana Silva');
  await act(() => db.documents.update(id, { deletedAt: null, deletedBy: null }));

  const area = await screen.findByRole('textbox', { name: 'Theirs' });
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });
  expect(content.calls.filter((call) => call === `acquire:${id}`)).toHaveLength(2);
});
