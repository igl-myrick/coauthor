// Highlights through a real collab server and what devices store (docs/adr/0006): the editors
// are the app's own, so what they record about moved text travels as it would there.
import { editorExtensions } from '@coauthor/editor';
import {
  anchorFor,
  createThread,
  quoteOf,
  threadPlacements,
  type Range,
} from '@coauthor/editor/comments';
import { createCollabServer } from '@coauthor/server';
import {
  createSignedInUser,
  seedDocument,
  seedGrant,
  serverDatabaseUrl,
  supabaseUrl,
} from '@coauthor/server/testing';
import { uuidv7 } from '@coauthor/shared';
import { createLocalDatabase } from '@coauthor/sync';
import { Editor } from '@tiptap/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { builtinEnvironments } from 'vitest/runtime';
import { createContentManager } from '../content/content-manager';
import { createOutdatedStore } from '../content/outdated-store';

// Editors need a DOM, but the test kit, the network and the storage need Node's own classes: so
// a DOM whose globals are added to Node's, and replace none.
let removeDom: () => unknown;
beforeAll(async () => {
  const ofNode = Object.getOwnPropertyDescriptors(globalThis);
  const environment = await builtinEnvironments.jsdom.setup(globalThis, {});
  removeDom = () => environment.teardown(globalThis);
  for (const [name, property] of Object.entries(ofNode)) {
    if (property.configurable === true) Object.defineProperty(globalThis, name, property);
  }
  // Which jsdom lacks, and the read-only caret wants.
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterAll(() => removeDom());

type User = { id: string; token: string };

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A user's device with the document open in an editor. */
async function openDevice(port: number, documentId: string, user: User) {
  const db = createLocalDatabase(`test-${uuidv7()}`);
  const manager = createContentManager({
    db,
    url: `ws://127.0.0.1:${port}`,
    getToken: () => Promise.resolve(user.token),
    outdated: createOutdatedStore({ storage: window.sessionStorage, window: undefined }),
    retryDelays: [50, 100],
  });
  cleanups.push(async () => {
    manager.closeAll();
    await db.delete();
  });
  const lease = manager.acquire(documentId, user.id);
  lease.setOnServer();
  manager.resume(user.id);
  const isIn = (state: ReturnType<typeof lease.getState>) =>
    state.kind === 'connected' && state.synced && state.unsyncedChanges === 0;
  const settled = () =>
    vi.waitFor(
      () => {
        expect([lease.getState(), lease.comments.getState()].every(isIn)).toBe(true);
      },
      { timeout: 5000, interval: 10 },
    );
  await settled();
  const comments = lease.comments.session.doc;
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(lease.session.doc, undefined, { comments }),
  });
  cleanups.push(() => {
    editor.destroy();
  });
  return {
    editor,
    comments,
    settled,
    goOffline: () => {
      manager.pause();
    },
    goOnline: () => {
      manager.resume(user.id);
    },
    shows() {
      const place = threadPlacements(editor.state).get('thread');
      return place?.status === 'placed' ? quoteOf(editor.state.doc, place) : place?.status;
    },
    /** Where some text in one paragraph is. */
    find(phrase: string): Range {
      let range: Range | null = null;
      editor.state.doc.descendants((node, pos) => {
        const at = node.text?.indexOf(phrase) ?? -1;
        if (at >= 0) range = { from: pos + at, to: pos + at + phrase.length };
      });
      if (range === null) throw new Error(`no "${phrase}"`);
      return range;
    },
  };
}

test("a comment stays on its text through an editor's offline edits", async () => {
  const server = createCollabServer({
    databaseUrl: serverDatabaseUrl,
    supabaseUrl,
    port: 0,
    debounce: 0,
    maxDebounce: 0,
  });
  const { port } = await server.listen();
  cleanups.push(() => server.destroy());
  const owner = await createSignedInUser();
  const other = await createSignedInUser();
  const documentId = await seedDocument(owner.id);
  await seedGrant(documentId, other.id, 'commenter');

  const editing = await openDevice(port, documentId, owner);
  editing.editor.commands.setContent('<p>First line</p><p>Hello brave new world</p>');
  await editing.settled();
  const commenting = await openDevice(port, documentId, other);
  await vi.waitFor(() => {
    expect(commenting.editor.getText()).toContain('brave new');
  });

  // The editor moves the text before they have heard of the comment.
  editing.goOffline();
  editing.editor.chain().setTextSelection(editing.find('brave').from).splitBlock().run();
  editing.editor.chain().setTextSelection(editing.find('brave').from).toggleBulletList().run();
  editing.editor.commands.insertContentAt(1, 'Typed ');
  const range = commenting.find('brave new');
  const anchor = anchorFor(commenting.editor.state, range);
  if (anchor === null) throw new Error('expected an anchor');
  createThread(commenting.comments, {
    id: 'thread',
    commentId: 'first',
    authorId: other.id,
    body: 'Is this the word?',
    anchor,
    quote: quoteOf(commenting.editor.state.doc, range),
  });
  await commenting.settled();
  expect(commenting.shows()).toBe('brave new');

  editing.goOnline();
  await vi.waitFor(() => {
    expect(editing.shows()).toBe('brave new');
    expect(commenting.editor.getText()).toContain('Typed First');
    expect(commenting.shows()).toBe('brave new');
  });
  await editing.settled();

  // A device that was never here works it out from what the server stored.
  const later = await openDevice(port, documentId, other);
  await vi.waitFor(() => {
    expect(later.shows()).toBe('brave new');
  });
});
