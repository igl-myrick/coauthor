import 'fake-indexeddb/auto';
import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, renameDocument, type LocalDatabase } from '@coauthor/sync';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { ConnectionState } from '../content/connection-state';
import { renderApp, testDatabase } from '../test/render-app';

let db: LocalDatabase;
let userId: Uuid;
let documentId: Uuid;

const WARNING =
  'Some of your changes may not have reached the server yet. If you leave now, they may be lost.';
const SET_ASIDE =
  'You have changes set aside from this document. If you leave now, they will be lost.';
const BODY =
  "You'll lose access to this document, and it will be removed from this device. The owner can share it with you again.";
const SETTLED: ConnectionState = {
  kind: 'connected',
  readOnly: false,
  synced: true,
  unsyncedChanges: 0,
};

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
  documentId = await createDocument(db, { title: 'Notes' });
});

afterEach(async () => {
  await db.delete();
});

/** Makes the document someone else's, shared with this user as `role`. */
async function sharedAs(role: Role) {
  const own = await db.accessGrants.get(['document', documentId, 'user', userId]);
  if (own === undefined) throw new Error('no grant');
  await db.accessGrants.put({ ...own, id: uuidv7(), principalId: uuidv7(), role: 'owner' });
  await db.accessGrants.update(['document', documentId, 'user', userId], { role });
}

/** Opens the document, sets its connection, and opens Share from the header. */
async function openFromDocument(state: ConnectionState) {
  const app = renderApp(db, `/documents/${documentId}`);
  await waitFor(() => {
    expect(app.content.calls).toContain(`acquire:${documentId}`);
  });
  act(() => {
    app.content.setState(documentId, state);
  });
  fireEvent.click(await screen.findByRole('button', { name: 'People' }));
  await screen.findByRole('dialog', { name: 'People with access to "Notes"' });
  return app;
}

const leaveButton = () => screen.getByRole('button', { name: 'Leave document' });

async function askToLeave() {
  // The role's live query can land just after the dialog shows.
  const button = await screen.findByRole('button', { name: 'Leave document' });
  button.focus();
  fireEvent.click(button);
  return screen.findByRole('alertdialog', { name: 'Leave "Notes"?' });
}

test("non-owners see Leave document; the owner doesn't", async () => {
  const app = renderApp(db, '/');
  act(() => {
    app.uiStore.getState().openShare(documentId);
  });
  await screen.findByRole('dialog', { name: 'Share "Notes"' });
  expect(screen.queryByRole('button', { name: 'Leave document' })).toBeNull();

  await sharedAs('commenter');
  await waitFor(() => {
    expect(leaveButton()).toBeTruthy();
  });
});

test('Leave asks first, focus on Cancel', async () => {
  await sharedAs('editor');
  await openFromDocument(SETTLED);
  const confirmation = await askToLeave();
  expect(confirmation.textContent).toContain(BODY);
  expect(document.activeElement).toBe(within(confirmation).getByRole('button', { name: 'Cancel' }));
});

test('no warning when connected and synced, even with outbox entries pending', async () => {
  await sharedAs('editor');
  await renameDocument(db, documentId, 'Notes');
  await openFromDocument(SETTLED);
  const confirmation = await askToLeave();
  expect(confirmation.textContent).not.toContain(WARNING);
});

test('warns an editor when changes may not have reached the server', async () => {
  await sharedAs('editor');
  await openFromDocument({ kind: 'offline' });
  expect((await askToLeave()).textContent).toContain(WARNING);
});

test("warns an editor when the connection can't be seen", async () => {
  await sharedAs('editor');
  const app = renderApp(db, '/');
  act(() => {
    app.uiStore.getState().openShare(documentId);
  });
  await screen.findByRole('dialog', { name: 'People with access to "Notes"' });
  expect((await askToLeave()).textContent).toContain(WARNING);
});

test('warns a commenter about a comment that may not have reached the server', async () => {
  await sharedAs('commenter');
  const app = await openFromDocument({ ...SETTLED, readOnly: true });
  act(() => {
    app.content.setCommentsState(documentId, SETTLED);
  });
  const confirmation = await askToLeave();
  expect(confirmation.textContent).not.toContain(WARNING);
  act(() => {
    app.content.setCommentsState(documentId, { ...SETTLED, unsyncedChanges: 1 });
  });
  expect(confirmation.textContent).toContain(WARNING);
});

test('no warning for a viewer', async () => {
  await sharedAs('viewer');
  await openFromDocument({ kind: 'offline' });
  expect((await askToLeave()).textContent).not.toContain(WARNING);
});

/** A record of refused edits, with a kept copy unless `copy` is null. */
async function refused(copy: Uint8Array | null) {
  await db.refusedEdits.add({
    id: uuidv7(),
    documentId,
    kind: 'content',
    role: 'viewer',
    refusedAt: new Date().toISOString(),
    copy,
    comments: 0,
  });
}

test('warns anyone about a copy set aside, synced or not', async () => {
  await sharedAs('viewer');
  await refused(new Uint8Array([0, 0]));
  await openFromDocument(SETTLED);
  const confirmation = await askToLeave();
  await waitFor(() => {
    expect(confirmation.textContent).toContain(SET_ASIDE);
  });
  expect(confirmation.textContent).not.toContain(WARNING);
});

test.each([
  ['a record without a copy', () => refused(null)],
  ['no record', () => Promise.resolve()],
])('no set-aside warning with %s', async (_, leave) => {
  await sharedAs('viewer');
  await refused(new Uint8Array([0, 0]));
  await openFromDocument(SETTLED);
  const confirmation = await askToLeave();
  // The records are read apart from the dialog. The warning going shows that they were read again.
  await waitFor(() => {
    expect(confirmation.textContent).toContain(SET_ASIDE);
  });
  await db.transaction('rw', db.refusedEdits, async () => {
    await db.refusedEdits.clear();
    await leave();
  });
  await waitFor(() => {
    expect(confirmation.textContent).not.toContain(SET_ASIDE);
  });
});

test('confirming leaves and lands on All documents', async () => {
  await sharedAs('editor');
  const app = await openFromDocument(SETTLED);
  const confirmation = await askToLeave();
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Leave' }));

  await waitFor(async () => {
    expect(await db.documents.get(documentId)).toBeUndefined();
  });
  expect(app.router.state.location.pathname).toBe('/');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(app.content.calls).toContain(`discard:${documentId}`);
  const last = (await db.outbox.orderBy('createdAt').toArray()).at(-1);
  expect(last?.op).toBe('grant.leave');
});

test('Cancel writes nothing and returns focus to Leave document', async () => {
  await sharedAs('editor');
  await openFromDocument(SETTLED);
  const confirmation = await askToLeave();
  const before = await db.outbox.count();
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
  expect(await db.outbox.count()).toBe(before);
  expect(document.activeElement).toBe(leaveButton());
  expect(await db.documents.get(documentId)).toBeDefined();
});

test('the Leave confirmation goes when the user becomes the owner', async () => {
  await sharedAs('editor');
  await openFromDocument(SETTLED);
  await askToLeave();
  await db.accessGrants.update(['document', documentId, 'user', userId], { role: 'owner' });
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
  expect(await db.documents.get(documentId)).toBeDefined();
});

test('Leave document is a secondary button in the danger tone', async () => {
  await sharedAs('editor');
  await openFromDocument(SETTLED);
  const button = await screen.findByRole('button', { name: 'Leave document' });
  expect(button.classList.contains('btn-secondary-outline')).toBe(true);
  expect(button.dataset.tone).toBe('danger');
});
