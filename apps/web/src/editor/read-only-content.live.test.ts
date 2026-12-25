// Refused edits design, §1: a viewer who types nothing has nothing refused, through a real collab
// server and the app's own editor. Here rather than in a browser because the writer's own editor
// would link the address and add a paragraph after the list before the content reached the server,
// and leave nothing for the viewer's to change.
import { CONTENT_FIELD } from '@coauthor/editor';
import { waitingContent } from '@coauthor/editor/persistence';
import { createCollabServer } from '@coauthor/server';
import {
  createSignedInUser,
  seedDocument,
  seedGrant,
  serverDatabaseUrl,
  supabaseUrl,
} from '@coauthor/server/testing';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, createLocalDatabase } from '@coauthor/sync';
import { afterEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { createContentManager, type ContentLease } from '../content/content-manager';
import { createOutdatedStore } from '../content/outdated-store';
import { addDomToNode } from '../test/dom-in-node';
import { putDocument, putGrant } from '../test/seed';

addDomToNode();

type User = { id: string; token: string };

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startServer(): Promise<number> {
  const server = createCollabServer({
    databaseUrl: serverDatabaseUrl,
    supabaseUrl,
    port: 0,
    debounce: 0,
    maxDebounce: 0,
  });
  const { port } = await server.listen();
  cleanups.push(() => server.destroy());
  return port;
}

/** A user's device, online. */
function deviceOf(user: User, port: number) {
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
  manager.resume(user.id);
  return {
    db,
    async open(documentId: string): Promise<ContentLease> {
      const lease = manager.acquire(documentId, user.id);
      lease.setOnServer();
      await untilSettled(lease);
      return lease;
    },
  };
}

/** Resolves once the server has everything from this device, and the other way around. */
function untilSettled(lease: ContentLease): Promise<void> {
  return vi.waitFor(
    () => {
      for (const doc of [lease, lease.comments]) {
        expect(doc.getState()).toMatchObject({
          kind: 'connected',
          synced: true,
          unsyncedChanges: 0,
        });
      }
    },
    { timeout: 5000, interval: 10 },
  );
}

function block(type: string, content: Y.XmlElement | string): Y.XmlElement {
  const element = new Y.XmlElement(type);
  element.insert(0, [typeof content === 'string' ? new Y.XmlText(content) : content]);
  return element;
}

const contentOf = (lease: ContentLease) => lease.session.doc.getXmlFragment(CONTENT_FIELD);

/** The document in the app's own editor, read-only. Gives the page. */
async function show(lease: ContentLease): Promise<HTMLElement> {
  // Only now: React looks for the DOM when it loads.
  const { createElement } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { ContentEditor } = await import('./ContentEditor');
  const page = document.createElement('div');
  const root = createRoot(page);
  root.render(
    createElement(ContentEditor, {
      doc: lease.session.doc,
      comments: lease.comments.session.doc,
      editable: false,
      label: 'Notes',
      onContentError: () => {
        throw new Error('the content should be readable');
      },
    }),
  );
  cleanups.push(() => {
    root.unmount();
  });
  return page;
}

test('a viewer who types nothing has nothing refused', async () => {
  const port = await startServer();
  const owner = await createSignedInUser();
  const viewer = await createSignedInUser();
  const reading = deviceOf(viewer, port);
  await bindUser(reading.db, viewer.id);
  /** A document the viewer has, whose owner has it open. */
  const share = async () => {
    const id = await seedDocument(owner.id);
    await seedGrant(id, viewer.id, 'viewer');
    await putDocument(reading.db, { id });
    await putGrant(reading.db, id, viewer.id, 'viewer');
    return { id, written: await deviceOf(owner, port).open(id) };
  };

  const { id, written } = await share();
  contentOf(written).push([
    block('paragraph', 'see example.com'),
    block('paragraph', 'More'),
    block('bulletList', block('listItem', block('paragraph', 'Last'))),
  ]);
  await untilSettled(written);
  const read = await reading.open(id);
  const replaced = vi.fn();
  read.onReplaced(replaced);
  const page = await show(read);
  await vi.waitFor(() => {
    expect(page.textContent).toContain('see example.com');
  });
  contentOf(written).insert(1, [block('paragraph', 'Written later')]);
  await vi.waitFor(() => {
    expect(page.textContent).toContain('Written later');
  });

  // Something the viewer did write, in another document, is refused and reset: by then so would
  // anything here have been.
  const other = await share();
  const edited = await reading.open(other.id);
  const otherReplaced = vi.fn();
  edited.onReplaced(otherReplaced);
  contentOf(edited).push([block('paragraph', 'Refused')]);
  await vi.waitFor(
    () => {
      expect(otherReplaced).toHaveBeenCalled();
    },
    { timeout: 10_000 },
  );

  expect(replaced).not.toHaveBeenCalled();
  expect((await reading.db.refusedEdits.toArray()).map((edits) => edits.documentId)).toEqual([
    other.id,
  ]);
  expect(await waitingContent(reading.db)).toEqual([]);
  await untilSettled(read);
  expect(page.querySelector('a')).toBeNull();
});
