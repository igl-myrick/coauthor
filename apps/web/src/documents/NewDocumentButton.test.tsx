import 'fake-indexeddb/auto';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';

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

const rail = () => screen.getByRole('navigation', { name: 'Main' });
const railButton = async () => {
  await screen.findByRole('navigation', { name: 'Main' });
  return within(rail()).getByRole('button', { name: 'New document' });
};

test("the rail's New document creates and opens the document", async () => {
  const { router } = renderApp(db, '/');

  fireEvent.click(await railButton());

  await waitFor(async () => {
    expect(await db.documents.count()).toBe(1);
  });
  const [document] = await db.documents.toArray();
  await waitFor(() => {
    expect(router.state.location.pathname).toBe(`/documents/${document?.id}`);
  });
  expect(document?.title).toBe('');
  // Besides the open it records (task 4.7), which may not be written yet.
  const outbox = (await db.outbox.toArray()).filter((entry) => entry.op !== 'userState.touch');
  expect(outbox.map((entry) => entry.op)).toEqual(['document.create']);
  const grants = await db.accessGrants.toArray();
  expect(grants.map((grant) => [grant.principalId, grant.role])).toEqual([[userId, 'owner']]);
  // The owner gets the document screen: the title field and the editor.
  expect(await screen.findByRole('textbox', { name: 'Title' })).toBeTruthy();
  expect(await screen.findByRole('textbox', { name: 'Untitled document' })).toBeTruthy();
});

test('the new document is first in the list', async () => {
  await createDocument(db, { title: 'Older' });
  const { router } = renderApp(db, '/');
  fireEvent.click(await railButton());
  await waitFor(() => {
    expect(router.state.location.pathname).toMatch(/^\/documents\//);
  });

  await act(() => router.navigate({ to: '/' }));

  const list = await screen.findByRole('list', { name: 'All documents' });
  await waitFor(() => {
    expect(
      within(list)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Untitled document', 'Older']);
  });
});

test('collapsed, New document is icon-only with its name', async () => {
  renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: 'Collapse navigation' }));

  const button = within(rail()).getByRole('button', { name: 'New document' });
  // The words stay as the name, shown only as a tooltip (NewDocumentButton.css).
  expect(button.closest<HTMLElement>('.new-document-wrap')?.dataset.iconOnly).toBe('true');
});

test('on a phone New document is the + in the list header', async () => {
  installMatchMedia(false, 375);
  await createDocument(db, { title: 'Plan' });
  renderApp(db, '/');

  await screen.findByRole('link', { name: 'Plan' });
  const heading = document.querySelector('.list-heading');
  if (!(heading instanceof HTMLElement)) throw new Error('no list heading');
  expect(within(heading).getByRole('button', { name: 'New document' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  expect(within(rail()).queryByRole('button', { name: 'New document' })).toBeNull();
});

test('on wide screens the list header has no New document', async () => {
  await createDocument(db, { title: 'Plan' });
  renderApp(db, '/');
  await screen.findByRole('link', { name: 'Plan' });
  expect(screen.getAllByRole('button', { name: 'New document' })).toHaveLength(1);
});

test('the empty state offers New document', async () => {
  const { router } = renderApp(db, '/');
  await screen.findByRole('heading', { name: 'Start your first document' });
  const empty = document.querySelector('.list-empty');
  if (!(empty instanceof HTMLElement)) throw new Error('no empty state');

  fireEvent.click(within(empty).getByRole('button', { name: 'New document' }));

  await waitFor(() => {
    expect(router.state.location.pathname).toMatch(/^\/documents\//);
  });
  expect(await db.documents.count()).toBe(1);
});

test('a double press creates one document', async () => {
  const { router } = renderApp(db, '/');
  const button = await railButton();

  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
  });

  await waitFor(() => {
    expect(router.state.location.pathname).toMatch(/^\/documents\//);
  });
  expect(await db.documents.count()).toBe(1);
});

test('pressing two New document buttons at once creates one document', async () => {
  const { router } = renderApp(db, '/');
  await screen.findByRole('heading', { name: 'Start your first document' });
  const empty = document.querySelector('.list-empty');
  if (!(empty instanceof HTMLElement)) throw new Error('no empty state');
  const emptyButton = within(empty).getByRole('button', { name: 'New document' });
  const button = await railButton();

  act(() => {
    fireEvent.click(button);
    fireEvent.click(emptyButton);
  });

  await waitFor(() => {
    expect(router.state.location.pathname).toMatch(/^\/documents\//);
  });
  expect(await db.documents.count()).toBe(1);
});

test('while one New document is creating, every New document is disabled', async () => {
  const { router } = renderApp(db, '/');
  await screen.findByRole('heading', { name: 'Start your first document' });
  const empty = document.querySelector('.list-empty');
  if (!(empty instanceof HTMLElement)) throw new Error('no empty state');
  const emptyButton = within(empty).getByRole('button', { name: 'New document' });
  const button = await railButton();

  act(() => {
    fireEvent.click(button);
  });

  expect(emptyButton.getAttribute('aria-disabled')).toBe('true');
  await waitFor(() => {
    expect(router.state.location.pathname).toMatch(/^\/documents\//);
  });
  // Just after the document opens, not with it.
  await waitFor(() => {
    expect(button.getAttribute('aria-disabled')).toBe('false');
  });
});

test('a create without a signed-in user goes to sign-in', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { router } = renderApp(db, '/');
  const button = await railButton();
  await db.syncMeta.delete('userId');

  fireEvent.click(button);

  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/sign-in');
  });
  expect(await db.documents.count()).toBe(0);
  expect(warn).toHaveBeenCalledWith('Creating a document failed', expect.anything());
});

test('a failed create shows the alert', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const add = vi.spyOn(db.documents, 'add').mockRejectedValueOnce(new Error('disk full'));
  const { router } = renderApp(db, '/');
  const button = await railButton();

  fireEvent.click(button);

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe("Couldn't create a document. Try again.");
  expect(rail().contains(alert)).toBe(true);
  expect(router.state.location.pathname).toBe('/');

  add.mockRestore();
  fireEvent.click(button);
  await waitFor(() => {
    expect(router.state.location.pathname).toMatch(/^\/documents\//);
  });
  expect(await db.documents.count()).toBe(1);
});
