import 'fake-indexeddb/auto';
import { CONTENT_FIELD, CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import { bindUser, type DocumentRecord, type LocalDatabase } from '@coauthor/sync';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import type { ConnectionState } from '../content/connection-state';
import { createOutdatedStore, type OutdatedStore } from '../content/outdated-store';
import { device } from '@coauthor/editor/testing';
import { installMatchMedia } from '../test/match-media';
import { fakeContentManager } from '../test/fake-content';
import { fakeSupabase } from '../test/fake-supabase';
import { memoryStorage, testDatabase } from '../test/render-app';
import { putDocument, putRejectedRename } from '../test/seed';
import { replaceContent } from '@coauthor/editor/persistence';
import { openContentSession } from './content-session';
import { downloadHtml } from './download-html';
import { DocumentScreen } from './DocumentScreen';
import { UiStoreProvider } from '../UiStoreProvider';
import { createPreferencesStore, PreferencesStoreContext } from '../preferences-store';
import { createUiStore, type UiStore } from '../ui-store';
import { useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  addReply,
  deleteComment,
  createThread,
  placeThread,
  readThreads,
} from '@coauthor/editor/comments';
import { within } from '@testing-library/react';

// The session's status comes from the app's routes, which these tests don't have.
vi.mock('../auth/session-status', () => ({ useHasSession: () => true }));
vi.mock('./download-html', () => ({ downloadHtml: vi.fn() }));

let db: LocalDatabase;
let userId: Uuid;
let fake: ReturnType<typeof fakeContentManager>;
let outdated: OutdatedStore;
let syncNow: ReturnType<typeof vi.fn<() => void>>;
let supabase: ReturnType<typeof fakeSupabase>;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
  fake = fakeContentManager(db);
  syncNow = vi.fn<() => void>();
  supabase = fakeSupabase();
  outdated = createOutdatedStore({ storage: memoryStorage(), window: undefined });
  // jsdom lays nothing out, and has no scrollIntoView.
  Element.prototype.scrollIntoView = () => undefined;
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

let store: UiStore;
let preferences = createPreferencesStore();
let selections: (string | null)[];
/** While true, `?comment=` has changed but the screen hasn't been given it yet. */
let selectionLags = false;

/** The screen, with `?comment=` kept in state as the route keeps it in the URL. */
function Selecting(props: { document: DocumentRecord; role: Role | null; initial: string | null }) {
  const [selected, setSelected] = useState(props.initial);
  return (
    <DocumentScreen
      db={db}
      supabase={supabase.client}
      content={fake.manager}
      outdated={outdated}
      userId={userId}
      document={props.document}
      role={props.role}
      syncNow={syncNow}
      selectedThread={selected}
      onSelectThread={(id) => {
        selections.push(id);
        if (!selectionLags) setSelected(id);
      }}
    />
  );
}

/** Opens the first thread's reply field there and gives its text box. */
function openReply(region: HTMLElement): HTMLElement {
  const field = within(region).getAllByRole('button', { name: 'Reply…' })[0];
  if (field === undefined) throw new Error('no reply field');
  fireEvent.click(field);
  return within(region).getByRole('textbox', { name: 'Reply' });
}

function renderScreen(
  document: DocumentRecord,
  role: Role | null = 'owner',
  selected: string | null = null,
  showAll = false,
) {
  store = createUiStore();
  localStorage.clear();
  preferences = createPreferencesStore();
  preferences.getState().setShowAllThreads(showAll);
  selections = [];
  selectionLags = false;
  // Only the context, which renders at once: `RouterProvider` would render the matched route.
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  const ui = (nextRole: Role | null) => (
    <RouterContextProvider router={router}>
      <PreferencesStoreContext value={preferences}>
        <UiStoreProvider store={store}>
          <Selecting document={document} role={nextRole} initial={selected} />
        </UiStoreProvider>
      </PreferencesStoreContext>
    </RouterContextProvider>
  );
  const view = render(ui(role));
  return { ...view, setRole: (next: Role | null) => view.rerender(ui(next)) };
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

test.each(['forbidden', 'not_found'] as const)(
  'a %s refusal syncs once and keeps the banner',
  async (reason) => {
    const document = await putDocument(db);
    await openEditable(document, 'viewer');
    expect(syncNow).not.toHaveBeenCalled();
    setState(document.id, { kind: 'refused', reason });
    setState(document.id, { kind: 'refused', reason });
    expect(syncNow).toHaveBeenCalledTimes(1);
    expect(bannerTexts()).toEqual([NO_ACCESS]);
  },
);

test('access refused right after the role was lowered syncs again', async () => {
  const document = await putDocument(db);
  await openEditable(document, 'editor');
  setState(document.id, READ_ONLY);
  expect(syncNow).toHaveBeenCalledTimes(1);
  setState(document.id, { kind: 'refused', reason: 'forbidden' });
  expect(syncNow).toHaveBeenCalledTimes(2);
});

test('an owner made read-only by the server syncs once', async () => {
  const document = await putDocument(db);
  await openEditable(document);
  setState(document.id, READ_ONLY);
  setState(document.id, { ...READ_ONLY, synced: false });
  expect(syncNow).toHaveBeenCalledTimes(1);
});

test('an editor made read-only syncs once, and stays locked when the connection drops', async () => {
  const document = await putDocument(db);
  const area = await openEditable(document, 'editor');
  await waitFor(() => {
    expect(area.getAttribute('contenteditable')).toBe('true');
  });
  setState(document.id, READ_ONLY);
  setState(document.id, { ...READ_ONLY, synced: false });
  expect(syncNow).toHaveBeenCalledTimes(1);

  setState(document.id, { kind: 'offline', wasReadOnly: true });
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(area.getAttribute('contenteditable')).toBe('false');
  expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
  expect(bannerTexts()).toEqual([VIEWER]);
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

test('a viewer gets no formatting toolbar', async () => {
  const document = await putDocument(db);
  await openEditable(document, 'viewer');
  expect(toolbar()).toBeNull();
});

/** The toolbar's controls: with only Comment for those who may comment but not edit. */
const controls = () =>
  [...(toolbar()?.querySelectorAll('button') ?? [])].map((control) =>
    control.getAttribute('aria-label'),
  );

test('a commenter gets no formatting, only Comment', async () => {
  const document = await putDocument(db);
  await openEditable(document, 'commenter');
  await waitFor(() => {
    expect(controls()).toEqual(['Comment']);
  });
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
    expect(controls()).toEqual(['Comment']);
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
  await waitFor(() => {
    expect(controls()).toEqual(['Comment']);
  });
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

  /** Opens a document with a thread on "brave new", and any more `setUp` adds. */
  async function openCommented(
    role: Role,
    {
      selected = null,
      setUp = () => undefined,
      overrides = {},
      showAll = false,
    }: {
      selected?: string | null;
      /** Every thread beside the page, as 4.10c showed them. */
      showAll?: boolean;
      setUp?: (other: ReturnType<typeof device>) => void;
      overrides?: Partial<DocumentRecord>;
    } = {},
  ) {
    const document = await putDocument(db, overrides);
    const other = device({ content: '<p>Hello brave new world</p>' });
    other.comment('brave new');
    setUp(other);
    for (const kind of ['content', 'comments'] as const) {
      const session = openContentSession(db, document.id, kind);
      await session.loaded;
      Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(other[kind]));
      session.close();
    }
    other.destroy();
    const view = renderScreen(document, role, selected, showAll);
    const area = await screen.findByRole('textbox', { name: document.title });
    await waitFor(() => {
      expect(area.textContent).toBe('Hello brave new world');
    });
    const lease = fake.manager.acquire(document.id, userId);
    await lease.comments.session.loaded;
    // Let the screen hear that they loaded.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    return { document, lease, area, view };
  }

  /** The page's editor: Tiptap keeps it on its element. */
  const currentEditor = (): Editor => {
    const dom = window.document.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror');
    if (dom?.editor === undefined) throw new Error('no editor');
    return dom.editor;
  };
  /** Someone else deletes the text, and that arrives. */
  const arrivesDeleted = (content: Y.Doc, phrase: string) => {
    const theirs = device();
    Y.applyUpdate(theirs.content, Y.encodeStateAsUpdate(content), 'remote');
    theirs.editor.commands.deleteRange(theirs.find(phrase));
    act(() => {
      Y.applyUpdate(content, Y.encodeStateAsUpdate(theirs.content), 'remote');
    });
    theirs.destroy();
  };
  const commentsButton = () => screen.getByRole('button', { name: /^Comments, \d+ open$/ });
  const openPanel = () => {
    fireEvent.click(commentsButton());
    return screen.getByRole('complementary', { name: 'Comments' });
  };
  /** The thread card on the page, if one is open. */
  const card = () => window.document.querySelector<HTMLElement>('.thread-card');
  /** The highlight on `text`. */
  const highlightOn = (text: string) =>
    waitFor(() => {
      const found = [...window.document.querySelectorAll<HTMLElement>('.comment-highlight')].find(
        (span) => span.textContent === text,
      );
      if (found === undefined) throw new Error(`no highlight on "${text}"`);
      return found;
    });
  const toolbarNames = () =>
    within(toolbar() ?? document.body)
      .getAllByRole('button')
      .map((control) => control.getAttribute('aria-label'));

  test('a viewer gets no toolbar, and threads without controls', async () => {
    await openCommented('viewer');
    expect(toolbar()).toBeNull();
    const panel = openPanel();
    expect(within(panel).getAllByRole('article')).toHaveLength(1);
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  test('a commenter gets a toolbar with only Comment', async () => {
    await openCommented('commenter');
    await waitFor(() => {
      expect(toolbarNames()).toEqual(['Comment']);
    });
  });

  test('an editor gets the full toolbar with Comment', async () => {
    await openCommented('editor');
    await waitFor(() => {
      expect(toolbarNames()).toContain('Comment');
    });
    expect(toolbarNames()).toContain('Bold');
  });

  test('an editor with an outdated app may still comment', async () => {
    await openCommented('editor');
    act(() => {
      outdated.report(CONTENT_SCHEMA_VERSION + 1);
    });
    await waitFor(() => {
      expect(toolbarNames()).toEqual(['Comment']);
    });
  });

  test('the header counts open threads', async () => {
    await openCommented('viewer');
    expect(commentsButton().getAttribute('aria-label')).toBe('Comments, 1 open');
  });

  test('after a contentError: no highlights, Comment disabled, threads listed, none detached, replies work', async () => {
    const document = await putDocument(db);
    const other = device({ content: '<p>Hello brave new world</p>' });
    other.comment('brave new');
    for (const kind of ['content', 'comments'] as const) {
      const session = openContentSession(db, document.id, kind);
      await session.loaded;
      Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(other[kind]));
      if (kind === 'content') {
        session.doc.getXmlFragment(CONTENT_FIELD).insert(0, [new Y.XmlElement('callout')]);
      }
      session.close();
    }
    other.destroy();
    renderScreen(document, 'editor');
    await waitFor(() => {
      expect(bannerTexts()).toEqual([`${OUTDATED}Update`]);
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await waitFor(() => {
      expect(toolbarNames()).toEqual(['Comment']);
    });
    expect(screen.getByRole('button', { name: 'Comment' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
    expect(window.document.querySelector('.comment-highlight')).toBeNull();
    const panel = openPanel();
    expect(within(panel).getAllByRole('article')).toHaveLength(1);
    expect(
      within(panel).queryByRole('region', { name: 'Text no longer in the document' }),
    ).toBeNull();
    fireEvent.change(openReply(panel), {
      target: { value: 'Still works' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Reply' }));
    expect(await within(panel).findByText('Still works')).toBeDefined();
  });

  test('a trashed document shows threads to its owner without controls', async () => {
    await openCommented('owner', { overrides: { deletedAt: '2026-12-01T00:00:00.000Z' } });
    const panel = openPanel();
    expect(within(panel).getAllByRole('article')).toHaveLength(1);
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  test('selecting a thread puts it in ?comment=', async () => {
    await openCommented('commenter');
    const panel = openPanel();
    fireEvent.click(within(panel).getByText('About brave new'));
    expect(selections).toEqual(['thread']);
    expect(within(panel).getByRole('article').hasAttribute('data-selected')).toBe(true);
  });

  test('with Show all threads, opening ?comment= opens the panel and scrolls to the thread', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    await openCommented('commenter', { selected: 'thread', showAll: true });
    const panel = await screen.findByRole('complementary', { name: 'Comments' });
    const thread = within(panel).getByRole('article');
    expect(thread.hasAttribute('data-selected')).toBe(true);
    await waitFor(() => {
      expect(scroll.mock.contexts).toContain(thread);
    });
  });

  test('on a phone, ?comment= opens the sheet', async () => {
    installMatchMedia(false, 375);
    Element.prototype.scrollIntoView = vi.fn();
    await openCommented('commenter', { selected: 'thread' });
    const sheet = await screen.findByRole('complementary', { name: 'Comments' });
    expect(sheet.closest('dialog')).not.toBeNull();
  });

  test('an unknown ?comment= is kept while syncing, then dropped once comments have synced', async () => {
    const { document } = await openCommented('commenter', { selected: 'nope' });
    expect(selections).toEqual([]);
    setState(document.id, { ...READ_WRITE, synced: false });
    expect(selections).toEqual([]);
    setState(document.id, READ_WRITE);
    await waitFor(() => {
      expect(selections).toEqual([null]);
    });
  });

  test('clicking overlapping highlights selects the shortest', async () => {
    await openCommented('commenter', {
      setUp: (other) => {
        other.comment('new', 'short');
      },
    });
    const highlight = await waitFor(() => {
      const found = [...window.document.querySelectorAll('.comment-highlight')].find(
        (span) => span.textContent === 'new',
      );
      if (found === undefined) throw new Error('no highlight on "new"');
      return found;
    });
    fireEvent.click(highlight);
    expect(selections).toEqual(['short']);
  });

  test('a click on the thread the screen still shows as selected is not lost', async () => {
    await openCommented('commenter', {
      selected: 'thread',
      setUp: (other) => {
        other.comment('Hello', 'other');
      },
    });
    selectionLags = true;
    fireEvent.click(await highlightOn('Hello'));
    fireEvent.click(await highlightOn('brave new'));
    expect(selections).toEqual(['other', 'thread']);
  });

  test('Ctrl+Alt+M opens the composer on the selection; on a caret in a highlight it moves focus to its thread', async () => {
    const { lease, area } = await openCommented('commenter');
    void lease;
    const editor = currentEditor();
    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });
    fireEvent.keyDown(area, { key: 'µ', code: 'KeyM', ctrlKey: true, altKey: true });
    const composer = await screen.findByRole('textbox', { name: 'Comment' });
    expect(screen.getByText('“Hello”')).toBeDefined();
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Comment' })).toBeNull();
    act(() => {
      editor.commands.setTextSelection(9);
    });
    fireEvent.keyDown(area, { key: 'µ', code: 'KeyM', ctrlKey: true, altKey: true });
    await waitFor(() => {
      expect(window.document.activeElement?.getAttribute('data-thread-id')).toBe('thread');
    });
    expect(selections).toContain('thread');
  });

  test('the composer takes focus when opened, not when it comes back by itself', async () => {
    const { area, view } = await openCommented('commenter');
    const editor = currentEditor();
    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });
    fireEvent.keyDown(area, { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true });
    const composer = await screen.findByRole('textbox', { name: 'Comment' });
    expect(window.document.activeElement).toBe(composer);
    // Holding text, so that focus leaving doesn't close it (the Tab rule).
    fireEvent.change(composer, { target: { value: 'Half' } });
    // Away from it, and then it goes and comes back: as when the server answers read-only for a
    // moment.
    area.focus();
    view.setRole('viewer');
    expect(screen.queryByRole('textbox', { name: 'Comment' })).toBeNull();
    view.setRole('commenter');
    expect(await screen.findByRole('textbox', { name: 'Comment' })).toBeDefined();
    expect(window.document.activeElement).toBe(area);
  });

  test('posting focuses the new thread and announces it', async () => {
    const { area } = await openCommented('commenter');
    const editor = currentEditor();
    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });
    fireEvent.keyDown(area, { key: 'm', code: 'KeyM', metaKey: true, altKey: true });
    const composer = await screen.findByRole('textbox', { name: 'Comment' });
    fireEvent.change(composer, { target: { value: 'Why hello?' } });
    fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true });
    await waitFor(() => {
      expect(window.document.activeElement?.getAttribute('aria-label')).toBe(' on “Hello”');
    });
    expect(await screen.findByText('Comment posted')).toBeDefined();
    expect(screen.queryByRole('textbox', { name: 'Comment' })).toBeNull();
  });

  test('deleting a thread’s last comment focuses the next thread', async () => {
    const { lease } = await openCommented('commenter');
    act(() => {
      for (const [id, quote] of [
        ['mine', 'Hello'],
        ['next', 'world'],
      ]) {
        createThread(lease.comments.session.doc, {
          id: id ?? '',
          commentId: `${id}-1`,
          authorId: userId,
          body: `Mine on ${quote}`,
          anchor: [1, 0, 1],
          quote: quote ?? '',
        });
      }
    });
    const panel = openPanel();
    // Their anchors aren't in this document, so they are under Lost.
    fireEvent.click(within(panel).getByRole('button', { name: 'Lost' }));
    const mine = within(panel).getByText('Mine on Hello').closest('article');
    if (!(mine instanceof HTMLElement)) throw new Error('no thread');
    fireEvent.click(within(mine).getByRole('button', { name: 'More for this comment' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    act(() => {
      within(mine).getByRole('button', { name: 'More for this comment' }).focus();
    });
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => {
      expect(readThreads(lease.comments.session.doc).map(({ id }) => id)).not.toContain('mine');
    });
    await waitFor(() => {
      expect(window.document.activeElement?.closest('article')?.textContent).toContain(
        'Mine on world',
      );
    });
  });

  test('a draft survives the margin turning into the panel, and is gone after leaving the document', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    const { view } = await openCommented('commenter', { showAll: true });
    const margin = await screen.findByRole('complementary', { name: 'Comments' });
    expect(margin.classList.contains('comments-margin')).toBe(true);
    fireEvent.change(openReply(margin), {
      target: { value: 'Half a reply' },
    });
    fireEvent.click(commentsButton());
    const panel = screen.getByRole('complementary', { name: 'Comments' });
    expect(panel.classList.contains('comments-panel')).toBe(true);
    expect(within(panel).getByRole<HTMLTextAreaElement>('textbox', { name: 'Reply' }).value).toBe(
      'Half a reply',
    );
    view.unmount();
    expect(store.getState().comments.drafts).toEqual({});
    width.mockRestore();
  });

  test('a commenter made a viewer loses the controls, and their draft stays until they leave', async () => {
    const { view } = await openCommented('commenter');
    const panel = openPanel();
    fireEvent.change(openReply(panel), {
      target: { value: 'Kept' },
    });
    view.setRole('viewer');
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(store.getState().comments.drafts).toEqual({ 'reply:thread': 'Kept' });
  });

  describe('one thread at a time (4.10f)', () => {
    test('a document opens with no threads showing', async () => {
      await openCommented('commenter');
      expect(screen.queryByRole('complementary', { name: 'Comments' })).toBeNull();
      expect(card()).toBeNull();
      expect(window.document.querySelector('.comment-thread')).toBeNull();
    });

    test('a click on a highlight opens its thread in a card', async () => {
      await openCommented('commenter');
      const highlight = await highlightOn('brave new');
      fireEvent.click(highlight);
      expect(selections).toEqual(['thread']);
      const shown = card();
      expect(
        within(shown ?? document.body)
          .getByRole('article')
          .getAttribute('aria-label'),
      ).toMatch(/ on “brave new”$/);
      expect(screen.queryByRole('complementary', { name: 'Comments' })).toBeNull();
      await waitFor(() => {
        expect(window.document.querySelector('.comment-highlight-selected')?.textContent).toBe(
          'brave new',
        );
      });
    });

    test('the shortcut in a highlight opens its card and moves focus into it', async () => {
      const { area } = await openCommented('commenter');
      act(() => {
        currentEditor().commands.setTextSelection(9);
      });
      fireEvent.keyDown(area, { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true });
      await waitFor(() => {
        expect(card()?.contains(window.document.activeElement)).toBe(true);
      });
    });

    test('Escape closes the card, clears ?comment= and returns focus to the text', async () => {
      const { area } = await openCommented('commenter');
      act(() => {
        currentEditor().commands.setTextSelection(9);
      });
      fireEvent.keyDown(area, { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true });
      const thread = await waitFor(() => {
        const found = card()?.querySelector('article');
        if (found == null) throw new Error('no card');
        return found;
      });
      fireEvent.keyDown(thread, { key: 'Escape' });
      expect(card()).toBeNull();
      expect(selections.at(-1)).toBeNull();
      expect(window.document.activeElement).toBe(area);
    });

    test('a click outside closes the card', async () => {
      await openCommented('commenter');
      fireEvent.click(await highlightOn('brave new'));
      expect(card()).not.toBeNull();
      fireEvent.pointerDown(window.document.body);
      expect(card()).toBeNull();
      expect(selections).toEqual(['thread', null]);
    });

    /** Opens the card on "brave new", with a reply of this person's own in it. */
    const openOwn = async () => {
      const opened = await openCommented('editor', {
        setUp: (other) => {
          other.comment('Hello', 'other');
        },
      });
      act(() => {
        addReply(opened.lease.comments.session.doc, 'thread', {
          id: 'mine',
          authorId: userId,
          body: 'My reply',
        });
      });
      fireEvent.click(await highlightOn('brave new'));
      const shown = card();
      if (shown === null) throw new Error('no card');
      return { ...opened, shown };
    };
    const openMenu = (shown: HTMLElement) => {
      fireEvent.click(within(shown).getByRole('button', { name: 'More for this comment' }));
    };
    const clickOutside = () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: /^Comments,/ }));
    };

    test('Escape in a comment’s menu closes only the menu', async () => {
      const { shown } = await openOwn();
      openMenu(shown);
      fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Edit' }), { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(card()).toBe(shown);
      expect(shown.contains(window.document.activeElement)).toBe(true);
    });

    test('Escape in "Delete this comment?" is left to the dialog', async () => {
      const { shown } = await openOwn();
      openMenu(shown);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
      const cancel = within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Cancel',
      });
      // Prevented, the browser wouldn't close the dialog.
      expect(fireEvent.keyDown(cancel, { key: 'Escape' })).toBe(true);
      expect(card()).toBe(shown);
    });

    test('a changed edit keeps the card open; an untouched one doesn’t', async () => {
      const { shown } = await openOwn();
      openMenu(shown);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
      const edit = within(shown).getByRole('textbox', { name: 'Edit comment' });
      fireEvent.change(edit, { target: { value: 'My longer reply' } });
      clickOutside();
      expect(card()).toBe(shown);
      fireEvent.change(edit, { target: { value: 'My reply' } });
      clickOutside();
      expect(card()).toBeNull();
    });

    test('an edit of a comment deleted elsewhere no longer keeps the card open', async () => {
      const { shown, lease } = await openOwn();
      openMenu(shown);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
      fireEvent.change(within(shown).getByRole('textbox', { name: 'Edit comment' }), {
        target: { value: 'My longer reply' },
      });
      act(() => {
        deleteComment(lease.comments.session.doc, 'thread', 'mine');
      });
      clickOutside();
      expect(card()).toBeNull();
    });

    test('resolving the card’s thread leaves focus on the text', async () => {
      const { shown, area } = await openOwn();
      const resolve = within(shown).getByRole('button', { name: 'Resolve' });
      act(() => {
        resolve.focus();
      });
      fireEvent.click(resolve);
      await waitFor(() => {
        expect(card()).toBeNull();
      });
      expect(window.document.activeElement).toBe(area);
    });

    test('threads on the same words each scroll to them from the panel', async () => {
      await openCommented('commenter', {
        setUp: (other) => {
          other.comment('brave new', 'second');
        },
      });
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      const panel = openPanel();
      const highlight = await highlightOn('brave new');
      for (const thread of within(panel).getAllByRole('article')) {
        scroll.mockClear();
        fireEvent.click(thread);
        expect(scroll.mock.contexts).toContain(highlight);
      }
    });

    test('a click on another highlight switches the card', async () => {
      await openCommented('commenter', {
        setUp: (other) => {
          other.comment('world', 'second');
        },
      });
      fireEvent.click(await highlightOn('brave new'));
      const second = await highlightOn('world');
      fireEvent.pointerDown(second);
      fireEvent.click(second);
      expect(selections).toEqual(['thread', 'second']);
      expect(within(card() ?? document.body).getByText('About world')).toBeDefined();
      expect(window.document.querySelectorAll('.thread-card')).toHaveLength(1);
    });

    test('a ?comment= link opens its card', async () => {
      await openCommented('commenter', { selected: 'thread' });
      await waitFor(() => {
        expect(card()?.querySelector('article')?.hasAttribute('data-selected')).toBe(true);
      });
      expect(screen.queryByRole('complementary', { name: 'Comments' })).toBeNull();
    });

    test('a link to a detached thread opens the panel on Lost', async () => {
      await openCommented('commenter', {
        selected: 'gone',
        // About text that isn't in this document.
        setUp: (other) => {
          createThread(other.comments, {
            id: 'gone',
            commentId: 'gone-1',
            authorId: userId,
            body: 'About Hello',
            anchor: [1, 0, 1],
            quote: 'Hello',
          });
        },
      });
      const panel = await screen.findByRole('complementary', { name: 'Comments' });
      expect(store.getState().comments.panelView).toBe('lost');
      expect(within(panel).getByRole('article', { name: /on “Hello”$/ })).toBeDefined();
    });

    test('the composer opens as a card, and posting turns it into the thread’s card, focused', async () => {
      const { area } = await openCommented('commenter');
      act(() => {
        currentEditor().commands.setTextSelection({ from: 1, to: 6 });
      });
      fireEvent.keyDown(area, { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true });
      const composer = await screen.findByRole('textbox', { name: 'Comment' });
      expect(card()?.contains(composer)).toBe(true);
      fireEvent.change(composer, { target: { value: 'Why hello?' } });
      fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true });
      await waitFor(() => {
        expect(window.document.activeElement?.getAttribute('aria-label')).toBe(' on “Hello”');
      });
      expect(card()?.contains(window.document.activeElement)).toBe(true);
      expect(screen.queryByRole('complementary', { name: 'Comments' })).toBeNull();
    });

    test('the composer stays, with what was written, when its text is deleted', async () => {
      const { area } = await openCommented('editor');
      act(() => {
        currentEditor().commands.setTextSelection({ from: 1, to: 6 });
      });
      fireEvent.keyDown(area, { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true });
      const composer = await screen.findByRole('textbox', { name: 'Comment' });
      expect(await highlightOn('Hello')).toBeDefined();
      fireEvent.change(composer, { target: { value: 'Why' } });
      act(() => {
        currentEditor().commands.deleteRange({ from: 1, to: 6 });
      });
      // Writing on draws the comments again.
      fireEvent.change(composer, { target: { value: 'Why hello?' } });
      expect(screen.getByRole('textbox', { name: 'Comment' })).toBe(composer);
      expect(card()?.contains(composer)).toBe(true);
    });

    test('a comment being written stays when the content is replaced, and posts without refused text', async () => {
      const { document, area, lease } = await openCommented('editor');
      const server = new Y.Doc();
      Y.applyUpdate(server, Y.encodeStateAsUpdate(lease.session.doc));
      act(() => {
        currentEditor().commands.insertContentAt(1, 'Refused ');
        currentEditor().commands.setTextSelection({ from: 1, to: 8 });
      });
      fireEvent.keyDown(area, { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true });
      const before = await screen.findByRole('textbox', { name: 'Comment' });
      fireEvent.change(before, { target: { value: 'Why refused?' } });

      await replaceContent(db, document.id, server);
      act(() => {
        fake.replace(document.id);
      });
      await waitFor(() => {
        const now = screen.getByRole('textbox', { name: document.title });
        expect(now).not.toBe(area);
        expect(now.textContent).toBe('Hello brave new world');
      });
      const composer = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Comment' });
      expect(composer.value).toBe('Why refused?');
      expect(screen.getByText('“Refused”')).toBeDefined();
      fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true });
      expect(await screen.findByText('Comment posted')).toBeDefined();

      const comments = fake.manager.acquire(document.id, userId).comments.session.doc;
      const thread = readThreads(comments).find(({ quote }) => quote === 'Refused');
      expect(thread?.comments[0]?.body).toBe('Why refused?');
      if (thread === undefined) throw new Error('no thread');
      expect(placeThread(currentEditor().state, thread)).toEqual({ status: 'detached' });
    });

    test('someone else’s new thread opens no card', async () => {
      const { lease } = await openCommented('commenter');
      act(() => {
        createThread(lease.comments.session.doc, {
          id: 'theirs',
          commentId: 'theirs-1',
          authorId: '00000000-0000-7000-8000-0000000000ff',
          body: 'From someone else',
          anchor: [1, 0, 1],
          quote: 'world',
        });
      });
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(card()).toBeNull();
      expect(selections).toEqual([]);
    });

    test('selecting a thread in the panel scrolls to its highlight and opens no card; closing the panel opens it', async () => {
      await openCommented('commenter');
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      const panel = openPanel();
      fireEvent.click(within(panel).getByText('About brave new'));
      expect(selections).toEqual(['thread']);
      const highlight = await highlightOn('brave new');
      await waitFor(() => {
        expect(scroll.mock.contexts).toContain(highlight);
      });
      expect(card()).toBeNull();
      fireEvent.click(within(panel).getByRole('button', { name: 'Close comments' }));
      await waitFor(() => {
        expect(card()).not.toBeNull();
      });
    });

    test('turning Show all threads on keeps the selected thread and its reply text', async () => {
      await openCommented('commenter');
      fireEvent.click(await highlightOn('brave new'));
      const shown = card();
      if (shown === null) throw new Error('no card');
      fireEvent.change(openReply(shown), { target: { value: 'Half' } });
      act(() => {
        preferences.getState().setShowAllThreads(true);
      });
      const panel = await screen.findByRole('complementary', { name: 'Comments' });
      expect(within(panel).getByRole('article').hasAttribute('data-selected')).toBe(true);
      expect(within(panel).getByRole<HTMLTextAreaElement>('textbox', { name: 'Reply' }).value).toBe(
        'Half',
      );
      expect(card()).toBeNull();
    });

    test('a card whose text is deleted closes, without moving focus', async () => {
      const { area, lease } = await openCommented('commenter');
      fireEvent.click(await highlightOn('brave new'));
      expect(card()).not.toBeNull();
      const elsewhere = screen.getByRole('button', { name: /^Comments,/ });
      elsewhere.focus();
      arrivesDeleted(lease.session.doc, 'brave new');
      await waitFor(() => {
        expect(card()).toBeNull();
      });
      expect(selections.at(-1)).toBeNull();
      expect(window.document.activeElement).toBe(elsewhere);
      void area;
    });

    test('a card someone else deletes the text of, with focus in it, leaves focus on the text', async () => {
      const { lease } = await openCommented('commenter');
      fireEvent.click(await highlightOn('brave new'));
      const reply = await screen.findByRole('button', { name: 'Reply…' });
      act(() => {
        reply.focus();
      });
      arrivesDeleted(lease.session.doc, 'brave new');
      await waitFor(() => {
        expect(card()).toBeNull();
      });
      expect(window.document.activeElement).toBe(currentEditor().view.dom);
    });

    test('a drag across a highlight opens no card', async () => {
      await openCommented('commenter');
      act(() => {
        currentEditor().commands.setTextSelection({ from: 3, to: 12 });
      });
      fireEvent.click(await highlightOn('brave new'));
      expect(selections).toEqual([]);
      expect(card()).toBeNull();
    });

    test('with Show all threads and no room for the margin, the panel opens with the document; closed, it stays closed', async () => {
      await openCommented('commenter', { showAll: true });
      const panel = await screen.findByRole('complementary', { name: 'Comments' });
      fireEvent.click(within(panel).getByRole('button', { name: 'Close comments' }));
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(screen.queryByRole('complementary', { name: 'Comments' })).toBeNull();
    });

    test('an editor deleting a thread’s text is told it moved to Lost, and Undo brings it back', async () => {
      await openCommented('editor');
      const status = await waitFor(() => {
        const found = window.document.querySelector('.lost-notice-region');
        if (found === null) throw new Error('no notice region');
        return found;
      });
      act(() => {
        currentEditor().commands.deleteRange({ from: 7, to: 16 });
      });
      await waitFor(() => {
        expect(status.textContent).toBe('Thread moved to Lost.Undo');
      });
      fireEvent.click(within(status as HTMLElement).getByRole('button', { name: 'Undo' }));
      await waitFor(() => {
        expect(status.textContent).toBe('');
      });
      expect(await highlightOn('brave new')).toBeDefined();
      // Back to typing: the button that had focus has gone.
      expect(window.document.activeElement).toBe(currentEditor().view.dom);
    });

    test('a commenter, who can’t change the text, has no notice', async () => {
      await openCommented('commenter');
      expect(window.document.querySelector('.lost-notice-region')).toBeNull();
    });

    test('on a phone, a highlight opens the sheet with only its thread; All comments shows the rest', async () => {
      installMatchMedia(false, 375);
      Element.prototype.scrollIntoView = vi.fn();
      await openCommented('commenter', {
        setUp: (other) => {
          other.comment('world', 'second');
        },
      });
      fireEvent.click(await highlightOn('brave new'));
      const sheet = await screen.findByRole('complementary', { name: 'Comments' });
      expect(sheet.closest('dialog')).not.toBeNull();
      expect(within(sheet).getAllByRole('article')).toHaveLength(1);
      fireEvent.click(within(sheet).getByRole('button', { name: 'All comments' }));
      const all = await screen.findByRole('complementary', { name: 'Comments' });
      expect(within(all).getAllByRole('article')).toHaveLength(2);
    });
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

describe('Make a copy', () => {
  const SYNCED: ConnectionState = {
    kind: 'connected',
    readOnly: false,
    synced: true,
    unsyncedChanges: 0,
  };

  test("the document's menu follows Share in the header", async () => {
    const document = await putDocument(db);
    renderScreen(document);
    await screen.findByRole('textbox', { name: 'Notes' });
    const buttons = within(screen.getByRole('banner')).getAllByRole('button');
    const share = buttons.findIndex((button) => button.textContent === 'Share');
    expect(buttons[share + 1]?.getAttribute('aria-label')).toBe('More actions for "Notes"');
  });

  test('a failed copy is an alert, until dismissed', async () => {
    supabase.rpc.mockResolvedValue({ data: null, error: new Error('Failed to fetch') } as never);
    const document = await putDocument(db);
    renderScreen(document);
    await screen.findByRole('textbox', { name: 'Notes' });
    setState(document.id, SYNCED);

    fireEvent.click(screen.getByRole('button', { name: 'More actions for "Notes"' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make a copy' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      "Couldn't make a copy. Check your connection and try again.",
    );
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Export and Print', () => {
  test('exports the open document', async () => {
    const document = await putDocument(db);
    await openEditable(document);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for "Notes"' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export as HTML' }));
    expect(downloadHtml).toHaveBeenCalledTimes(1);
    const [html, fileName] = vi.mocked(downloadHtml).mock.calls[0] ?? [];
    expect(html).toContain('Body text');
    expect(html).toContain('<title>Notes</title>');
    expect(fileName).toBe('Notes.html');
  });

  test('prints', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    const document = await putDocument(db);
    await openEditable(document);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for "Notes"' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Print or save as PDF' }));
    expect(print).toHaveBeenCalledTimes(1);
  });
  test('the page carries the whole title for printing', async () => {
    const title = `A long title ${'that goes on '.repeat(12)}to the end`;
    const document = await putDocument(db, { title });
    renderScreen(document);
    await screen.findByRole('textbox', { name: title });
    const heading = window.document.querySelector('.document-page > .print-title');
    expect(heading?.textContent).toBe(title);
    expect(heading?.getAttribute('dir')).toBe('auto');
    expect(heading?.getAttribute('aria-hidden')).toBe('true');
  });

  test('an untitled document prints as Untitled document', async () => {
    const document = await putDocument(db, { title: '' });
    renderScreen(document);
    await screen.findByRole('textbox', { name: 'Untitled document' });
    expect(window.document.querySelector('.print-title')?.textContent).toBe('Untitled document');
  });
});

describe('After an import', () => {
  test('the banner names what was left out, until dismissed', async () => {
    const document = await putDocument(db);
    renderScreen(document);
    await screen.findByRole('textbox', { name: 'Notes' });
    act(() => {
      store.getState().setImportNotice(document.id, ['image', 'table']);
    });
    const banner = await screen.findByText("Some content wasn't imported: images, tables.");
    const region = banner.closest('.document-banner');
    if (!(region instanceof HTMLElement)) throw new Error('no banner');
    fireEvent.click(within(region).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/Some content wasn't imported/)).toBeNull();
    expect(store.getState().importNotices[document.id]).toBeUndefined();
  });

  test('no notice, no banner', async () => {
    const document = await putDocument(db);
    renderScreen(document);
    await screen.findByRole('textbox', { name: 'Notes' });
    expect(screen.queryByText(/Some content wasn't imported/)).toBeNull();
  });
});

describe('When the content is replaced', () => {
  const replace = (document: DocumentRecord) => {
    act(() => {
      fake.replace(document.id);
    });
  };
  /** Resolves once the editor shows the content again, in a new area. */
  const reopened = (before: HTMLElement) =>
    waitFor(() => {
      const area = screen.getByRole('textbox', { name: 'Notes' });
      expect(area).not.toBe(before);
      expect(area.textContent).toBe('Body text');
    });
  const body = () => window.document.querySelector('.document-body');

  test('focus that was in the text stays in the page', async () => {
    const document = await putDocument(db);
    const area = await openEditable(document);
    act(() => {
      area.focus();
    });
    expect(window.document.activeElement).toBe(area);

    replace(document);
    expect(window.document.activeElement).toBe(body());
    await reopened(area);
    expect(window.document.activeElement).toBe(body());
  });

  test('focus in the title stays there', async () => {
    const document = await putDocument(db);
    const area = await openEditable(document);
    const title = screen.getByRole('textbox', { name: 'Title' });
    act(() => {
      title.focus();
    });

    replace(document);
    expect(window.document.activeElement).toBe(title);
    await reopened(area);
    expect(window.document.activeElement).toBe(title);
  });

  test('focus on a banner stays there', async () => {
    const document = await putDocument(db);
    await putRejectedRename(db, document.id, 'Other');
    const area = await openEditable(document);
    const details = await screen.findByRole('button', { name: 'Details' });
    act(() => {
      details.focus();
    });

    replace(document);
    await reopened(area);
    expect(window.document.activeElement).toBe(details);
  });

  test('the toolbar and the server connection come back for the new content', async () => {
    const document = await putDocument(db);
    const area = await openEditable(document);

    replace(document);
    expect(screen.queryByRole('toolbar')).toBeNull();
    await reopened(area);
    expect(await screen.findByRole('toolbar')).toBeDefined();
    expect(fake.onServerCalls).toEqual([document.id, document.id]);
  });
});
