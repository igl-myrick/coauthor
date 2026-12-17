import 'fake-indexeddb/auto';
import { CONTENT_FIELD, CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import { bindUser, type DocumentRecord, type LocalDatabase } from '@coauthor/sync';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import type { ConnectionState } from '../content/connection-state';
import { createOutdatedStore, type OutdatedStore } from '../content/outdated-store';
import { device } from '../test/comment-devices';
import { fakeContentManager } from '../test/fake-content';
import { memoryStorage, testDatabase } from '../test/render-app';
import { putDocument, putRejectedRename } from '../test/seed';
import { openContentSession } from './content-session';
import { DocumentScreen } from './DocumentScreen';
import { UiStoreProvider } from '../UiStoreProvider';

let db: LocalDatabase;
let userId: Uuid;
let fake: ReturnType<typeof fakeContentManager>;
let outdated: OutdatedStore;
let syncNow: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
  fake = fakeContentManager(db);
  syncNow = vi.fn<() => void>();
  outdated = createOutdatedStore({ storage: memoryStorage(), window: undefined });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete();
});

const VIEWER = 'You can view this document';
const NO_ACCESS = "You don't have access to this document";
const TRASHED = 'This document is in Trash';
const OUTDATED = 'Update coauthor to keep editing';

// The document's banners, not any other status region.
const bannerTexts = () =>
  screen
    .queryAllByRole('status')
    .filter((region) => region.classList.contains('document-banner'))
    .map((banner) => banner.textContent);

function renderScreen(document: DocumentRecord, role: Role | null = 'owner') {
  return render(
    <UiStoreProvider>
      <DocumentScreen
        db={db}
        content={fake.manager}
        outdated={outdated}
        userId={userId}
        document={document}
        role={role}
        syncNow={syncNow}
      />
    </UiStoreProvider>,
  );
}

/** Writes a paragraph to a document's stored content, as another session would. */
async function storeText(documentId: Uuid, text: string) {
  const session = openContentSession(db, documentId);
  await session.loaded;
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  session.doc.getXmlFragment(CONTENT_FIELD).insert(0, [paragraph]);
  session.close();
}

/** The editor once it is editable, with `text` in it. */
async function openEditable(document: DocumentRecord, role: Role | null = 'owner') {
  await storeText(document.id, 'Body text');
  renderScreen(document, role);
  const area = await screen.findByRole('textbox', { name: document.title });
  await waitFor(() => {
    expect(area.textContent).toBe('Body text');
  });
  return area;
}

function setState(documentId: Uuid, state: ConnectionState) {
  act(() => {
    fake.setState(documentId, state);
  });
}

test('the page shows skeleton lines while the content loads', async () => {
  const document = await putDocument(db);
  renderScreen(document);
  const page = screen.getByRole('article');
  expect(page.getAttribute('aria-busy')).toBe('true');
  expect(screen.queryByRole('textbox', { name: 'Notes' })).toBeNull();
  expect(await screen.findByRole('textbox', { name: 'Notes' })).toBeDefined();
  expect(page.getAttribute('aria-busy')).toBe('false');
});

test('a failed load says so on the page', async () => {
  const document = await putDocument(db);
  db.close();
  renderScreen(document);
  expect(
    await screen.findByText(
      "This document couldn't be opened on this device. Reload to try again.",
    ),
  ).toBeDefined();
});

test('a document the server has is put on the server; one it lacks is not', async () => {
  const synced = await putDocument(db, { changeSeq: 10 });
  const view = renderScreen(synced);
  await screen.findByRole('textbox', { name: 'Notes' });
  expect(fake.onServerCalls).toEqual([synced.id]);
  view.unmount();

  const local = await putDocument(db, { changeSeq: null, syncState: 'pending' });
  renderScreen(local);
  await screen.findByRole('textbox', { name: 'Notes' });
  expect(fake.onServerCalls).toEqual([synced.id]);
});

test.each([
  ['forbidden', NO_ACCESS],
  ['not_found', NO_ACCESS],
  ['trashed', TRASHED],
] as const)('refused %s says so and makes everything read-only', async (reason, banner) => {
  const document = await putDocument(db);
  const area = await openEditable(document, 'viewer');

  setState(document.id, { kind: 'refused', reason });

  expect(bannerTexts()).toEqual([banner]);
  expect(area.getAttribute('contenteditable')).toBe('false');
  expect(screen.getByRole('heading', { level: 1, name: 'Notes' })).toBeDefined();
  expect(area.textContent).toBe('Body text');
});

test.each(['forbidden', 'trashed'] as const)('refused %s locks an owner too', async (reason) => {
  const document = await putDocument(db);
  const area = await openEditable(document);
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });

  setState(document.id, { kind: 'refused', reason });

  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('false');
  });
  expect(screen.getByRole('heading', { level: 1, name: 'Notes' })).toBeDefined();
  expect(area.textContent).toBe('Body text');
});

test('the header says where the connection stands', async () => {
  const document = await putDocument(db);
  await openEditable(document);
  const statusLine = () =>
    screen.getAllByRole('status').find((region) => region.classList.contains('document-status'));
  setState(document.id, { kind: 'connected', readOnly: false, synced: true, unsyncedChanges: 0 });
  await waitFor(() => {
    expect(statusLine()?.textContent).toBe('Saved');
  });
  setState(document.id, { kind: 'offline' });
  await waitFor(() => {
    expect(statusLine()?.textContent).toBe('Offline · changes saved on this device');
  });
});

test('refused invalid_name is read-only with no banner', async () => {
  const document = await putDocument(db);
  const area = await openEditable(document);
  setState(document.id, { kind: 'refused', reason: 'invalid_name' });
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('false');
  });
  expect(bannerTexts()).toEqual([]);
});

test.each([{ kind: 'unavailable' }, { kind: 'paused' }, { kind: 'offline' }] as const)(
  '$kind keeps the editor editable with no banner',
  async (state) => {
    const document = await putDocument(db);
    const area = await openEditable(document);
    setState(document.id, state);
    await waitFor(() => {
      expect(area.getAttribute('contenteditable')).toBe('true');
    });
    expect(screen.getByRole('textbox', { name: 'Title' })).toBeDefined();
    expect(bannerTexts()).toEqual([]);
  },
);

const READ_ONLY: ConnectionState = {
  kind: 'connected',
  readOnly: true,
  synced: true,
  unsyncedChanges: 0,
};

test("the server's read-only answer is final for an owner", async () => {
  const document = await putDocument(db);
  const area = await openEditable(document);
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });

  setState(document.id, READ_ONLY);

  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('false');
  });
  // Never "You can view this document": it is the owner's own.
  expect(bannerTexts()).toEqual([]);
  expect(screen.getByRole('heading', { level: 1, name: 'Notes' })).toBeDefined();
});

test('a read-write answer never upgrades a local viewer', async () => {
  const document = await putDocument(db);
  const area = await openEditable(document, 'viewer');
  setState(document.id, { kind: 'connected', readOnly: false, synced: true, unsyncedChanges: 0 });
  // Let any later render and effect land before looking.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(area.getAttribute('contenteditable')).toBe('false');
  expect(bannerTexts()).toEqual([VIEWER]);
});

test('with a content error, a read-only answer shows only the outdated banner and locks the title', async () => {
  const document = await putDocument(db);
  const session = openContentSession(db, document.id);
  await session.loaded;
  session.doc.getXmlFragment(CONTENT_FIELD).insert(0, [new Y.XmlElement('callout')]);
  session.close();
  renderScreen(document);
  await waitFor(() => {
    expect(bannerTexts()).toEqual([`${OUTDATED}Update`]);
  });

  setState(document.id, READ_ONLY);

  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(bannerTexts()).toEqual([`${OUTDATED}Update`]);
  // The app itself isn't outdated, so the read-only answer is about the role: the server
  // would refuse a rename, and the title is locked.
  await waitFor(() => {
    expect(screen.getByRole('heading', { level: 1, name: document.title })).toBeDefined();
  });
  expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
});

test('while outdated, a read-only answer shows only the outdated banner', async () => {
  const document = await putDocument(db);
  await openEditable(document);
  act(() => {
    outdated.report(CONTENT_SCHEMA_VERSION + 1);
  });
  setState(document.id, READ_ONLY);
  expect(bannerTexts()).toEqual([`${OUTDATED}Update`]);
  // The title is metadata: an outdated app can still rename.
  expect(screen.getByRole('textbox', { name: 'Title' })).toBeDefined();
});

const trashedRow = () =>
  putDocument(db, { deletedAt: '2026-12-02T09:00:00.000Z', deletedBy: userId });

test('the owner of a trashed document gets the Trash banner and Restore', async () => {
  const document = await trashedRow();
  const area = await openEditable(document);
  expect(bannerTexts()).toEqual([`${TRASHED}Restore`]);
  setState(document.id, READ_ONLY);
  expect(area.getAttribute('contenteditable')).toBe('false');
  expect(bannerTexts()).toEqual([`${TRASHED}Restore`]);
});

test('the Trash banner comes after the outdated one, and keeps Restore', async () => {
  await openEditable(await trashedRow());
  act(() => {
    outdated.report(CONTENT_SCHEMA_VERSION + 1);
  });
  expect(bannerTexts()).toEqual([`${OUTDATED}Update`, `${TRASHED}Restore`]);
});

test('a trashed refusal syncs once and keeps the banner', async () => {
  const document = await putDocument(db);
  await openEditable(document, 'viewer');
  expect(syncNow).not.toHaveBeenCalled();
  setState(document.id, { kind: 'refused', reason: 'trashed' });
  setState(document.id, { kind: 'refused', reason: 'trashed' });
  expect(syncNow).toHaveBeenCalledTimes(1);
  // No Restore: the row isn't in Trash here yet, and only its owner can restore it.
  expect(bannerTexts()).toEqual([TRASHED]);
});

test("another refusal doesn't sync", async () => {
  const document = await putDocument(db);
  await openEditable(document, 'viewer');
  setState(document.id, { kind: 'refused', reason: 'forbidden' });
  expect(syncNow).not.toHaveBeenCalled();
});

test('an owner made read-only by the server syncs once', async () => {
  const document = await putDocument(db);
  await openEditable(document);
  setState(document.id, READ_ONLY);
  setState(document.id, { ...READ_ONLY, synced: false });
  expect(syncNow).toHaveBeenCalledTimes(1);
});

test('no sync for an owner who is outdated or already in Trash', async () => {
  const trashed = await trashedRow();
  await openEditable(trashed);
  setState(trashed.id, READ_ONLY);
  cleanup();

  const live = await putDocument(db);
  await openEditable(live);
  act(() => {
    outdated.report(CONTENT_SCHEMA_VERSION + 1);
  });
  setState(live.id, READ_ONLY);
  expect(syncNow).not.toHaveBeenCalled();
});

test('outdated locks the editor, keeps the title editable, and offers Update', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  const document = await putDocument(db);
  const area = await openEditable(document);
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });

  act(() => {
    outdated.report(CONTENT_SCHEMA_VERSION + 1);
  });

  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('false');
  });
  expect(bannerTexts()).toEqual([`${OUTDATED}Update`]);
  expect(screen.getByRole('textbox', { name: 'Title' })).toBeDefined();
  expect(area.textContent).toBe('Body text');

  fireEvent.click(screen.getByRole('button', { name: 'Update' }));
  expect(reload).toHaveBeenCalledTimes(1);
});

test('content this app cannot read shows the outdated banner with Update', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  const document = await putDocument(db);
  const session = openContentSession(db, document.id);
  await session.loaded;
  session.doc.getXmlFragment(CONTENT_FIELD).insert(0, [new Y.XmlElement('callout')]);
  session.close();
  renderScreen(document);

  await waitFor(() => {
    expect(bannerTexts()).toEqual([`${OUTDATED}Update`]);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Update' }));
  expect(reload).toHaveBeenCalledTimes(1);
});

const toolbar = () => screen.queryByRole('toolbar', { name: 'Formatting' });

test('an owner gets the formatting toolbar', async () => {
  const document = await putDocument(db);
  await openEditable(document);
  await waitFor(() => {
    expect(toolbar()).not.toBeNull();
  });
});

test.each(['viewer', 'commenter'] as const)('a %s gets no formatting toolbar', async (role) => {
  const document = await putDocument(db);
  await openEditable(document, role);
  expect(toolbar()).toBeNull();
});

test('an outdated app gets no formatting toolbar', async () => {
  const document = await putDocument(db);
  await openEditable(document);
  await waitFor(() => {
    expect(toolbar()).not.toBeNull();
  });
  act(() => {
    outdated.report(CONTENT_SCHEMA_VERSION + 1);
  });
  await waitFor(() => {
    expect(toolbar()).toBeNull();
  });
});

test('content this app cannot read gets no formatting toolbar', async () => {
  const document = await putDocument(db);
  const session = openContentSession(db, document.id);
  await session.loaded;
  session.doc.getXmlFragment(CONTENT_FIELD).insert(0, [new Y.XmlElement('callout')]);
  session.close();
  renderScreen(document);
  await waitFor(() => {
    expect(bannerTexts()).toEqual([`${OUTDATED}Update`]);
  });
  expect(toolbar()).toBeNull();
});

const CHANGES_REJECTED = "Some of your changes weren't savedDetails";
const CREATE_REJECTED = 'This document is only on this deviceDetails';
const REJECTED_CREATE = {
  syncState: 'conflict',
  conflictReason: 'invalid',
  version: 0,
  changeSeq: null,
} as const;

test.each([
  ['an owner', 'owner', [CHANGES_REJECTED]],
  ['a viewer, before what they may do', 'viewer', [CHANGES_REJECTED, VIEWER]],
] as const)('rejected changes have a banner: %s', async (_, role, banners) => {
  const document = await putDocument(db);
  await putRejectedRename(db, document.id, 'Mine');
  renderScreen(document, role);
  await waitFor(() => {
    expect(bannerTexts()).toEqual(banners);
  });
});

test('the rejected changes banner comes after the outdated one, and before Trash', async () => {
  const document = await putDocument(db, { deletedAt: '2026-12-01T09:00:00.000Z' });
  await putRejectedRename(db, document.id, 'Mine');
  outdated.report(CONTENT_SCHEMA_VERSION + 1);
  renderScreen(document);
  await waitFor(() => {
    expect(bannerTexts()).toEqual([`${OUTDATED}Update`, CHANGES_REJECTED, `${TRASHED}Restore`]);
  });
});

test.each([false, true])(
  'a rejected create has one banner, stays editable and is not shared (rejected changes: %s)',
  async (withChanges) => {
    const document = await putDocument(db, REJECTED_CREATE);
    if (withChanges) await putRejectedRename(db, document.id, 'Mine');
    const area = await openEditable(document);
    // Let the read of its rejected changes land too.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(bannerTexts()).toEqual([CREATE_REJECTED]);
    expect(area.getAttribute('contenteditable')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Title' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    expect(screen.getByText('Not syncing · changes saved on this device')).toBeDefined();
  },
);

test('a conflict an old version of the app left has no banner', async () => {
  await openEditable(await putDocument(db, { ...REJECTED_CREATE, version: 3 }));
  expect(bannerTexts()).toEqual([]);
  expect(screen.getByRole('button', { name: 'Share' })).toBeDefined();
});

describe('comments', () => {
  const READ_WRITE: ConnectionState = { ...READ_ONLY, readOnly: false };

  /** Opens a document with a thread on "brave new", and what breaks its anchor from elsewhere. */
  async function openCommented(
    role: Role,
    { trashed = false, before }: { trashed?: boolean; before?: () => void } = {},
  ) {
    const document = await putDocument(db, trashed ? { deletedAt: new Date().toISOString() } : {});
    const other = device({ content: '<p>Hello brave new world</p>', mayRepair: () => false });
    other.comment('brave new');
    for (const kind of ['content', 'comments'] as const) {
      const session = openContentSession(db, document.id, kind);
      await session.loaded;
      Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(other[kind]));
      session.close();
    }
    before?.();
    renderScreen(document, role);
    const area = await screen.findByRole('textbox', { name: document.title });
    await waitFor(() => {
      expect(area.textContent).toBe('Hello brave new world');
    });
    const lease = fake.manager.acquire(document.id, userId);
    await lease.comments.session.loaded;
    // Let the screen hear that they loaded.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    let repairs = 0;
    lease.comments.session.doc.on('update', () => (repairs += 1));
    return {
      document,
      lease,
      area,
      breakAnchor: () => {
        other.editor.chain().setTextSelection(other.find('brave').from).splitBlock().run();
        act(() => {
          Y.applyUpdate(lease.session.doc, Y.encodeStateAsUpdate(other.content), 'remote');
        });
      },
      repairs: () => repairs,
    };
  }

  test.each(['owner', 'editor', 'commenter'] as const)(
    'a broken highlight is repaired for an %s',
    async (role) => {
      const { breakAnchor, repairs } = await openCommented(role);
      breakAnchor();
      expect(repairs()).toBe(1);
    },
  );

  test('an outdated app without a content error still repairs', async () => {
    const { document, breakAnchor, repairs } = await openCommented('editor', {
      before: () => {
        outdated.report(CONTENT_SCHEMA_VERSION + 1);
      },
    });
    setState(document.id, READ_ONLY);
    act(() => {
      fake.setCommentsState(document.id, READ_WRITE);
    });
    expect(bannerTexts()[0]).toContain(OUTDATED);
    breakAnchor();
    expect(repairs()).toBe(1);
  });

  test('nothing is repaired for a viewer', async () => {
    const { breakAnchor, repairs } = await openCommented('viewer');
    breakAnchor();
    expect(repairs()).toBe(0);
  });

  test('nothing is repaired in Trash', async () => {
    const { breakAnchor, repairs } = await openCommented('owner', { trashed: true });
    breakAnchor();
    expect(repairs()).toBe(0);
  });

  test('nothing is repaired once the server says read-only', async () => {
    const { document, breakAnchor, repairs } = await openCommented('commenter');
    act(() => {
      fake.setCommentsState(document.id, READ_ONLY);
    });
    breakAnchor();
    expect(repairs()).toBe(0);
  });

  test('a failed save of comments shows the same banner', async () => {
    const { document, lease } = await openCommented('commenter');
    setState(document.id, { ...READ_ONLY });
    const full = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    const add = vi.spyOn(db.table('$contents.doc_updates'), 'add').mockRejectedValue(full);
    act(() => {
      lease.comments.session.doc.getMap('threads').set('new', 'comment');
    });
    expect((await screen.findByRole('alert')).textContent).toContain(
      "Couldn't save changes on this device.",
    );
    add.mockRestore();
  });

  test('comments that cannot load leave the document working, and its status true', async () => {
    const document = await putDocument(db);
    const acquire = fake.manager.acquire.bind(fake.manager);
    vi.spyOn(fake.manager, 'acquire').mockImplementation((...args) => {
      const lease = acquire(...args);
      const loaded = Promise.reject(new Error('unreadable'));
      loaded.catch(() => {});
      Object.defineProperty(lease.comments.session, 'loaded', { value: loaded });
      return lease;
    });
    const area = await openEditable(document);
    act(() => {
      fake.setCommentsState(document.id, { kind: 'waiting' });
    });
    setState(document.id, READ_WRITE);
    expect(await screen.findByText('Saved')).toBeDefined();
    expect(area.getAttribute('contenteditable')).toBe('true');
    expect(bannerTexts()).toEqual([]);
  });
});
