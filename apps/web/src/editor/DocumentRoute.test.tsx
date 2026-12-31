import 'fake-indexeddb/auto';
import { CONTENT_FIELD } from '@coauthor/editor';
import { openContentSession } from './content-session';
import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  createDocument,
  purgeDocument,
  renameDocument,
  trashDocument,
  type LocalDatabase,
} from '@coauthor/sync';
import type { Editor } from '@tiptap/react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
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
  await db.delete();
});

const path = (id: Uuid) => `/documents/${id}`;
const VIEWER = 'You can view this document';
const COMMENTER = 'You can view and comment on this document';
const OUTDATED = 'Update coauthor to keep editing';
const NO_LONGER = 'You no longer have access to this document';
/** The owner's Trash banner, with its button. */
const IN_TRASH = 'This document is in TrashRestore';

/** The editor's editable area; its accessible name is the document's display title. */
const editorArea = (name: string) => screen.findByRole('textbox', { name });
const editorOf = (area: HTMLElement) => (area as HTMLElement & { editor: Editor }).editor;
// The document's banners, not the app's other status regions (the rail's status line).
const bannerTexts = () =>
  screen
    .queryAllByRole('status')
    .filter((region) => region.classList.contains('document-banner'))
    .map((banner) => banner.textContent);

async function sharedDocument(role: Role, title = 'Notes') {
  const document = await putDocument(db, { title });
  await putGrant(db, document.id, uuidv7(), 'owner');
  await putGrant(db, document.id, userId, role);
  return document;
}

/** Writes content to a document's stored content, as another session would. */
async function storeContent(documentId: Uuid, write: (doc: Y.Doc) => void) {
  const session = openContentSession(db, documentId);
  await session.loaded;
  write(session.doc);
  session.close();
}

test('a new document opens editable with no banner', async () => {
  const id = await createDocument(db, { title: '' });
  renderApp(db, path(id));

  const area = await editorArea('Untitled document');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });
  expect(screen.getByRole('textbox', { name: 'Title' })).toBeDefined();
  expect(bannerTexts()).toEqual([]);
});

test('typed text is there after leaving and coming back', async () => {
  const id = await createDocument(db, { title: 'Plan' });
  const { router } = renderApp(db, path(id));
  const area = await editorArea('Plan');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });
  act(() => {
    editorOf(area).commands.insertContent('Remember this');
  });

  await act(() => router.navigate({ to: '/' }));
  await screen.findByRole('heading', { level: 1, name: 'All documents' });
  await act(() => router.navigate({ to: '/documents/$documentId', params: { documentId: id } }));

  await waitFor(async () => {
    expect((await editorArea('Plan')).textContent).toBe('Remember this');
  });
});

test.each([
  ['owner', true, []],
  ['editor', true, []],
  ['commenter', false, [COMMENTER]],
  ['viewer', false, [VIEWER]],
] as const)('a %s gets the right editor, title and banner', async (role, editable, banners) => {
  const document = await sharedDocument(role);
  renderApp(db, path(document.id));

  const area = await editorArea('Notes');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe(String(editable));
  });
  if (editable) {
    expect(screen.getByRole('textbox', { name: 'Title' })).toBeDefined();
  } else {
    expect(screen.getByRole('heading', { level: 1, name: 'Notes' })).toBeDefined();
  }
  expect(bannerTexts()).toEqual(banners);
});

test('no grant on this device is read-only with no banner', async () => {
  const document = await putDocument(db);
  renderApp(db, path(document.id));
  const area = await editorArea('Notes');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('false');
  });
  expect(bannerTexts()).toEqual([]);
});

test('a role lowered while open turns the editor read-only', async () => {
  const document = await sharedDocument('editor');
  renderApp(db, path(document.id));
  const area = await editorArea('Notes');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });

  await act(() =>
    db.accessGrants.update(['document', document.id, 'user', userId], { role: 'viewer' }),
  );

  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('false');
  });
  expect(bannerTexts()).toEqual([VIEWER]);
});

test('going straight from one document to another binds the new one', async () => {
  const first = await createDocument(db, { title: 'First' });
  const second = await createDocument(db, { title: 'Second' });
  await storeContent(second, (doc) => {
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText('Second body')]);
    doc.getXmlFragment(CONTENT_FIELD).insert(0, [paragraph]);
  });
  const { router } = renderApp(db, path(first));
  const firstArea = await editorArea('First');
  await waitFor(() => {
    expect(firstArea.getAttribute('contenteditable')).toBe('true');
  });
  act(() => {
    editorOf(firstArea).commands.insertContent('First body');
  });

  await act(() =>
    router.navigate({ to: '/documents/$documentId', params: { documentId: second } }),
  );

  await waitFor(async () => {
    expect((await editorArea('Second')).textContent).toBe('Second body');
  });
  let stored = '';
  await storeContent(second, (doc) => {
    stored = doc.getXmlFragment(CONTENT_FIELD).toJSON();
  });
  expect(stored).not.toContain('First body');
});

test('an unknown document is not on this device', async () => {
  renderApp(db, path(uuidv7()));
  expect(await screen.findByText("This document isn't on this device.")).toBeDefined();
});

test('a purged document is not on this device', async () => {
  const document = await putDocument(db, { purgedAt: '2026-12-02T09:00:00.000Z' });
  await putGrant(db, document.id, userId, 'owner');
  renderApp(db, path(document.id));
  expect(await screen.findByText("This document isn't on this device.")).toBeDefined();
});

test('a trashed document is read-only for its owner and closed to others', async () => {
  const deleted = { deletedAt: '2026-12-02T09:00:00.000Z', deletedBy: userId };
  const owned = await putDocument(db, { ...deleted, title: 'Mine' });
  await putGrant(db, owned.id, userId, 'owner');
  const shared = await putDocument(db, { ...deleted, title: 'Theirs' });
  await putGrant(db, shared.id, uuidv7(), 'owner');
  await putGrant(db, shared.id, userId, 'editor');

  const { router } = renderApp(db, path(owned.id));
  const area = await editorArea('Mine');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('false');
  });
  expect(bannerTexts()).toEqual([IN_TRASH]);

  await act(() =>
    router.navigate({ to: '/documents/$documentId', params: { documentId: shared.id } }),
  );
  expect(await screen.findByText('This document is in Trash')).toBeDefined();
  expect(screen.queryByRole('textbox', { name: 'Theirs' })).toBeNull();
});

describe('Restore', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The owner's own trashed document, open at its page. */
  async function openTrashed() {
    const document = await putDocument(db, {
      title: 'Mine',
      deletedAt: '2026-12-02T09:00:00.000Z',
      deletedBy: userId,
    });
    await putGrant(db, document.id, userId, 'owner');
    const { router } = renderApp(db, path(document.id));
    const area = await editorArea('Mine');
    const button = screen.getByRole('button', { name: 'Restore' });
    return { document, router, area, button };
  }
  const restores = async () =>
    (await db.outbox.toArray()).filter((entry) => entry.op === 'document.restore').length;

  test('brings the document back in place', async () => {
    const { document, router, area, button } = await openTrashed();
    button.focus();
    fireEvent.click(button);

    await waitFor(() => {
      expect(area.getAttribute('contenteditable')).toBe('true');
    });
    expect(await db.documents.get(document.id)).toMatchObject({ deletedAt: null, deletedBy: null });
    expect(bannerTexts()).toEqual([]);
    expect(router.state.location.pathname).toBe(path(document.id));
    expect(await screen.findByText('Restored "Mine"')).toBeDefined();
    await waitFor(() => {
      expect(window.document.activeElement?.className).toBe('document-body');
    });
  });

  test('pressed twice restores once', async () => {
    const { button } = await openTrashed();
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => {
      expect(bannerTexts()).toEqual([]);
    });
    await screen.findByText('Restored "Mine"');
    expect(await restores()).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('that fails says so and keeps the banner', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { button } = await openTrashed();
    vi.spyOn(db.documents, 'put').mockRejectedValueOnce(new Error('disk full'));
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Couldn\'t restore "Mine". Try again.',
    );
    expect(bannerTexts()).toEqual([IN_TRASH]);

    fireEvent.click(button);
    await waitFor(() => {
      expect(bannerTexts()).toEqual([]);
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

test("a failed restore's message goes when the document is restored elsewhere", async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { id } = await putDocument(db, {
    title: 'Mine',
    deletedAt: '2026-12-02T09:00:00.000Z',
    deletedBy: userId,
  });
  await putGrant(db, id, userId, 'owner');
  renderApp(db, path(id));
  await editorArea('Mine');
  const failing = vi.spyOn(db.documents, 'put').mockRejectedValueOnce(new Error('disk full'));
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
  await screen.findByRole('alert');
  failing.mockRestore();

  await act(() => db.documents.update(id, { deletedAt: null, deletedBy: null }));

  await waitFor(() => {
    expect(bannerTexts()).toEqual([]);
  });
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each([
  ['moves from the Restore button to the document', true],
  ['stays where it is when the Restore button lacks it', false],
])('when the document is restored elsewhere, focus %s', async (_label, onButton) => {
  const { id } = await putDocument(db, {
    title: 'Mine',
    deletedAt: '2026-12-02T09:00:00.000Z',
    deletedBy: userId,
  });
  await putGrant(db, id, userId, 'owner');
  renderApp(db, path(id));
  await editorArea('Mine');
  if (onButton) screen.getByRole('button', { name: 'Restore' }).focus();
  const before = window.document.activeElement;

  await act(() => db.documents.update(id, { deletedAt: null, deletedBy: null }));

  await waitFor(() => {
    expect(bannerTexts()).toEqual([]);
  });
  if (onButton) {
    expect(window.document.activeElement?.className).toBe('document-body');
  } else {
    expect(window.document.activeElement).toBe(before);
  }
});

test('a document trashed in another tab locks while open', async () => {
  const id = await createDocument(db, { title: 'Mine' });
  renderApp(db, path(id));
  const area = await editorArea('Mine');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });
  expect(screen.getByRole('button', { name: 'Share' })).toBeDefined();

  await act(() => trashDocument(db, id));

  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('false');
  });
  expect(bannerTexts()).toEqual([IN_TRASH]);
  expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
});

test('a document removed while open shows that it is gone, without an error', async () => {
  const errors = vi.spyOn(console, 'error');
  const id = await createDocument(db, { title: 'Doomed' });
  renderApp(db, path(id));
  await editorArea('Doomed');

  await act(() => purgeDocument(db, id));

  expect(await screen.findByText("This document isn't on this device.")).toBeDefined();
  expect(screen.queryByRole('textbox', { name: 'Doomed' })).toBeNull();
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

test('content this app cannot read shows the update banner first', async () => {
  const document = await sharedDocument('viewer');
  await storeContent(document.id, (content) => {
    content.getXmlFragment(CONTENT_FIELD).insert(0, [new Y.XmlElement('callout')]);
  });
  renderApp(db, path(document.id));

  await waitFor(() => {
    expect(bannerTexts()).toEqual([`${OUTDATED}Update`, VIEWER]);
  });
});

test('on a phone the document header is the one top bar', async () => {
  installMatchMedia(false, 375);
  const id = await createDocument(db, { title: 'Pocket' });
  renderApp(db, path(id));
  await editorArea('Pocket');

  const header = screen.getByRole('banner');
  const buttons = screen.getAllByRole('button', { name: 'Open navigation' });
  expect(buttons).toHaveLength(1);
  expect(within(header).getByRole('button', { name: 'Open navigation' })).toBe(buttons[0]);
  expect(within(header).getByRole('textbox', { name: 'Title' })).toBeDefined();

  fireEvent.click(buttons[0] as HTMLElement);
  expect(screen.getByRole('navigation', { name: 'Main' })).toBeDefined();
});

test.each([
  ['a missing document', "This document isn't on this device."],
  ['a trashed document of someone else', 'This document is in Trash'],
])('on a phone %s still has the menu button', async (_label, message) => {
  installMatchMedia(false, 375);
  let id: Uuid = uuidv7();
  if (message === 'This document is in Trash') {
    const document = await putDocument(db, { deletedAt: '2026-12-02T09:00:00.000Z' });
    await putGrant(db, document.id, uuidv7(), 'owner');
    await putGrant(db, document.id, userId, 'editor');
    id = document.id;
  }
  renderApp(db, path(id));
  expect(await screen.findByText(message)).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  expect(screen.getByRole('link', { name: 'All documents' })).toBeDefined();
});

test('a document created offline connects once its create syncs, without a new lease', async () => {
  const id = await createDocument(db, { title: 'Draft' });
  const { content } = renderApp(db, path(id));
  const area = await editorArea('Draft');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });
  expect(content.onServerCalls).toEqual([]);

  // The push lands: the row gets its change_seq.
  await act(() => db.documents.update(id, { changeSeq: 10, syncState: 'synced' }));
  await waitFor(() => {
    expect(content.onServerCalls).toEqual([id]);
  });

  // A rename sets the row pending again; the lease stays and nothing is acquired anew.
  await act(() => renameDocument(db, id, 'Final'));
  await editorArea('Final');
  expect((await db.documents.get(id))?.syncState).toBe('pending');
  expect(content.calls).toEqual([`acquire:${id}`]);
  expect(content.onServerCalls).toEqual([id]);
});

test('leaving a document releases its lease; another document acquires anew', async () => {
  const first = await createDocument(db, { title: 'First' });
  const second = await createDocument(db, { title: 'Second' });
  const { router, content } = renderApp(db, path(first));
  await editorArea('First');

  await act(() =>
    router.navigate({ to: '/documents/$documentId', params: { documentId: second } }),
  );
  await editorArea('Second');
  // The route shows its frame while the next row loads, so the first lease is back by then.
  expect(content.calls).toEqual([`acquire:${first}`, `release:${first}`, `acquire:${second}`]);

  await act(() => router.navigate({ to: '/' }));
  await screen.findByRole('heading', { level: 1, name: 'All documents' });
  expect(content.calls).toEqual([
    `acquire:${first}`,
    `release:${first}`,
    `acquire:${second}`,
    `release:${second}`,
  ]);
});

test('a refusal through the app turns the screen read-only with its banner', async () => {
  const document = await sharedDocument('editor');
  const { content } = renderApp(db, path(document.id));
  const area = await editorArea('Notes');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });

  act(() => {
    content.setState(document.id, { kind: 'refused', reason: 'forbidden' });
  });

  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('false');
  });
  expect(bannerTexts()).toEqual(["You don't have access to this document"]);
});

test.each([
  ['into', 1280, 375],
  ['out of', 375, 1280],
])(
  'turning a window %s the phone width keeps the open document and its share dialog',
  async (_label, from, to) => {
    const media = installMatchMedia(false, from);
    const id = await createDocument(db, { title: 'Turn' });
    const { uiStore } = renderApp(db, path(id));
    const area = await editorArea('Turn');
    await waitFor(() => {
      expect(area.getAttribute('contenteditable')).toBe('true');
    });
    act(() => {
      editorOf(area).commands.insertContent('Hello');
    });
    act(() => {
      uiStore.getState().openShare(id);
    });
    const field = within(await screen.findByRole('dialog')).getByRole('searchbox', {
      name: 'Add people',
    });
    fireEvent.change(field, { target: { value: 'ali' } });

    act(() => {
      media.setWidth(to);
    });

    // The same editor, with its undo history; the same dialog, with what was typed.
    expect(screen.getByRole('textbox', { name: 'Turn' })).toBe(area);
    expect(editorOf(area).can().undo()).toBe(true);
    expect(screen.getByRole('searchbox', { name: 'Add people' })).toBe(field);
    expect((field as HTMLInputElement).value).toBe('ali');
  },
);

describe('recording opens for Recent', () => {
  const openedAt = async (id: Uuid) =>
    (await db.documentUserState.get([userId, id]))?.lastOpenedAt ?? null;
  const touches = async () =>
    (await db.outbox.toArray()).filter((entry) => entry.op === 'userState.touch');

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('opening a document records it', async () => {
    const document = await sharedDocument('viewer');
    renderApp(db, path(document.id));

    await waitFor(async () => {
      expect(await openedAt(document.id)).not.toBeNull();
    });
    expect((await touches()).map((entry) => entry.entityId)).toEqual([document.id]);
  });

  test('each document opened is recorded', async () => {
    const first = await sharedDocument('editor', 'First');
    const second = await sharedDocument('editor', 'Second');
    const { router } = renderApp(db, path(first.id));
    await editorArea('First');
    await waitFor(async () => {
      expect(await openedAt(first.id)).not.toBeNull();
    });
    expect(await openedAt(second.id)).toBeNull();

    await act(() =>
      router.navigate({ to: '/documents/$documentId', params: { documentId: second.id } }),
    );
    await waitFor(async () => {
      expect(await openedAt(second.id)).not.toBeNull();
    });
  });

  test("a layout change or a new role doesn't record again", async () => {
    const media = installMatchMedia(false, 1280);
    const document = await sharedDocument('editor');
    renderApp(db, path(document.id));
    const area = await editorArea('Notes');
    await waitFor(async () => {
      expect(await openedAt(document.id)).not.toBeNull();
    });
    await db.outbox.clear();

    act(() => {
      media.setWidth(375);
    });
    await act(() =>
      db.accessGrants.update(['document', document.id, 'user', userId], { role: 'viewer' }),
    );
    await waitFor(() => {
      expect(area.getAttribute('contenteditable')).toBe('false');
    });
    expect(await touches()).toEqual([]);
  });

  test('a trashed or missing document records nothing', async () => {
    const deleted = { deletedAt: '2026-12-02T09:00:00.000Z', deletedBy: userId };
    const owned = await putDocument(db, { ...deleted, title: 'Mine' });
    await putGrant(db, owned.id, userId, 'owner');
    const theirs = await putDocument(db, deleted);
    await putGrant(db, theirs.id, uuidv7(), 'owner');
    await putGrant(db, theirs.id, userId, 'editor');
    const { router } = renderApp(db, path(owned.id));
    await editorArea('Mine');

    for (const [documentId, message] of [
      [theirs.id, 'This document is in Trash'],
      [uuidv7(), "This document isn't on this device."],
    ] as const) {
      await act(() => router.navigate({ to: '/documents/$documentId', params: { documentId } }));
      expect(await screen.findByText(message)).toBeDefined();
    }
    expect(await db.documentUserState.count()).toBe(0);
    expect(await touches()).toEqual([]);
  });

  test("a failed record doesn't get in the way", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(db.documentUserState, 'put').mockRejectedValue(new Error('disk full'));
    const document = await sharedDocument('editor');
    renderApp(db, path(document.id));

    const area = await editorArea('Notes');
    await waitFor(() => {
      expect(area.getAttribute('contenteditable')).toBe('true');
    });
    await waitFor(() => {
      expect(warn).toHaveBeenCalledWith('Recording an opened document failed', expect.anything());
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a failed save on this device', () => {
  // Closing the app drops the unsaved changes; leaving the document doesn't (save again design).
  const NOT_SAVED_OFFLINE =
    "Couldn't save changes on this device. Keep the app open and go online to sync them.";
  const NOT_SAVED_ONLINE =
    "Couldn't save changes on this device. Keep the app open until this document says Saved.";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Opens a new document and makes its next save on the device fail. */
  async function failingDocument() {
    const id = await createDocument(db, { title: 'Full' });
    const app = renderApp(db, path(id));
    const area = await editorArea('Full');
    await waitFor(() => {
      expect(area.getAttribute('contenteditable')).toBe('true');
    });
    const full = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    const add = vi.spyOn(db.table('$contents.doc_updates'), 'add').mockRejectedValue(full);
    const makeRoom = () => {
      add.mockRestore();
    };
    return { id, app, area, makeRoom };
  }

  test('shows a banner offline, keeps editing, and keeps what was typed', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { area } = await failingDocument();

    act(() => {
      editorOf(area).commands.insertContent('Kept');
    });

    const banner = await screen.findByRole('alert');
    expect(banner.classList.contains('document-banner')).toBe(true);
    expect(banner.textContent).toBe(NOT_SAVED_OFFLINE);
    expect(area.getAttribute('contenteditable')).toBe('true');
    expect(area.textContent).toBe('Kept');
    // The status line no longer says the changes are saved on this device.
    expect(screen.getByText('Offline')).toBeDefined();
    expect(screen.queryByText(/changes saved on this device/)).toBeNull();
  });

  test('the banner goes once the changes are saved on the device', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { area, makeRoom } = await failingDocument();
    act(() => {
      editorOf(area).commands.insertContent('Kept');
    });
    await screen.findByRole('alert');

    makeRoom();
    await waitFor(
      () => {
        expect(screen.queryByRole('alert')).toBeNull();
      },
      { timeout: 5000 },
    );
    expect(await screen.findByText('Offline · changes saved on this device')).toBeDefined();
    expect(area.textContent).toBe('Kept');
  });

  test('online, the banner says to keep the app open', async () => {
    const { id, app, area } = await failingDocument();
    act(() => {
      app.content.setState(id, {
        kind: 'connected',
        readOnly: false,
        synced: false,
        unsyncedChanges: 1,
      });
    });

    act(() => {
      editorOf(area).commands.insertContent('Kept');
    });

    expect((await screen.findByRole('alert')).textContent).toBe(NOT_SAVED_ONLINE);
    expect(area.getAttribute('contenteditable')).toBe('true');
  });
});

describe('changes the server rejected', () => {
  const CHANGES_REJECTED = "Some of your changes weren't savedDetails";
  const openDetails = async () => {
    const details = await screen.findByRole('button', { name: 'Details' });
    details.focus();
    fireEvent.click(details);
    return screen.findByRole('dialog');
  };

  test('a change rejected while the document is open shows its banner', async () => {
    const id = await createDocument(db, { title: 'Mine' });
    renderApp(db, path(id));
    await editorArea('Mine');
    expect(bannerTexts()).toEqual([]);

    await act(() => putRejectedRename(db, id, 'Plan'));
    await waitFor(() => {
      expect(bannerTexts()).toEqual([CHANGES_REJECTED]);
    });
  });

  test('Details opens the dialog, and Dismiss takes the banner away', async () => {
    const id = await createDocument(db, { title: 'Mine' });
    await putRejectedRename(db, id, 'Plan');
    renderApp(db, path(id));
    await openDetails();
    expect(screen.getByRole('dialog', { name: 'Changes not saved to "Mine"' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    await waitFor(() => {
      expect(bannerTexts()).toEqual([]);
    });
    expect(await screen.findByText('Dismissed')).toBeDefined();
    expect(document.activeElement?.className).toBe('document-body');
  });

  test('when the document goes, the dialog closes and focus moves to what it says', async () => {
    const shared = await sharedDocument('editor');
    await putRejectedRename(db, shared.id, 'Plan');
    renderApp(db, path(shared.id));
    await openDetails();
    await act(() => db.documents.delete(shared.id));

    const message = await screen.findByRole('heading', { name: NO_LONGER });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(message);
  });

  test('focus is on that message as soon as it shows, never on the page in between', async () => {
    const shared = await sharedDocument('editor');
    await putRejectedRename(db, shared.id, 'Plan');
    renderApp(db, path(shared.id));
    await openDetails();
    const text = NO_LONGER;
    const focusedWhenShown = new Promise<string | null | undefined>((resolve) => {
      const observer = new MutationObserver(() => {
        if (screen.queryByText(text) === null) return;
        observer.disconnect();
        resolve(document.activeElement?.textContent);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    // Not in act, which would run every effect before the observer is told.
    await db.documents.delete(shared.id);

    await screen.findByText(text);
    expect(await focusedWhenShown).toBe(text);
  });

  test('Retry with a rejected share left keeps focus on Details', async () => {
    const id = await createDocument(db, { title: 'Mine' });
    await db.outbox.clear();
    await db.documents.update(id, { syncState: 'conflict', conflictReason: 'invalid' });
    await putRejectedRename(db, id, 'Plan');
    renderApp(db, path(id));
    await openDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(bannerTexts()).toEqual([CHANGES_REJECTED]);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Details' }));
  });

  test('discarding an open document goes to All documents', async () => {
    const id = await createDocument(db, { title: 'Mine' });
    await db.outbox.clear();
    await db.documents.update(id, { syncState: 'conflict', conflictReason: 'invalid' });
    const { router } = renderApp(db, path(id));
    await editorArea('Mine');
    await openDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    const asked = await screen.findByRole('alertdialog', { name: 'Discard "Mine"?' });
    fireEvent.click(within(asked).getByRole('button', { name: 'Discard' }));

    await waitFor(async () => {
      expect(await db.documents.get(id)).toBeUndefined();
    });
    expect(router.state.location.pathname).toBe('/');
    // Said by the app: the screen it happened on has gone.
    const said = await screen.findByText('Discarded "Mine"');
    expect(said.getAttribute('aria-live')).toBe('polite');
    expect(said.getAttribute('role')).toBeNull();
  });
});

test('refused edits are saved from the banner, and the new document opens', async () => {
  const { id } = await sharedDocument('viewer', 'Plan');
  await putRefusedEdits(db, id, { copy: copyHolding('my edits') });
  const supabase = fakeSupabase();
  supabase.rpc.mockImplementation(((name: string) =>
    Promise.resolve({ data: name === 'authorize_copy' ? true : [], error: null })) as never);
  const { router } = renderApp(db, path(id), supabase);
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save as a new document' }));

  const area = await editorArea('Copy of Plan');
  await waitFor(() => {
    expect(area.textContent).toBe('my edits');
  });
  expect(router.state.location.pathname).not.toBe(path(id));
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(() => router.navigate({ to: '/documents/$documentId', params: { documentId: id } }));
  await editorArea('Plan');
  await waitFor(() => {
    expect(bannerTexts()).toEqual([VIEWER]);
  });
});
