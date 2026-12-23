import 'fake-indexeddb/auto';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { uuidv7 } from '@coauthor/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

const rail = () => screen.getByRole('navigation', { name: 'Main' });

function fileInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('no file input');
  return input;
}

const pick = (input: HTMLInputElement, file: File) => {
  fireEvent.change(input, { target: { files: [file] } });
};

const page = (body: string, title = 'Imported') =>
  new File([`<html><head><title>${title}</title></head><body>${body}</body></html>`], 'a.html', {
    type: 'text/html',
  });

test('Import follows New document in the rail and takes only HTML', async () => {
  renderApp(db, '/');
  await screen.findByRole('navigation', { name: 'Main' });
  const buttons = within(rail()).getAllByRole('button');
  const create = buttons.findIndex((b) => b.textContent === 'New document');
  expect(buttons[create + 1]?.textContent).toBe('Import');
  expect(fileInput(rail()).accept).toBe('.html,.htm,text/html');
});

test('picking a file imports it and opens it', async () => {
  const { router } = renderApp(db, '/');
  await screen.findByRole('navigation', { name: 'Main' });
  pick(fileInput(rail()), page('<p>Hello</p>'));
  await waitFor(async () => {
    expect(await db.documents.count()).toBe(1);
  });
  const [row] = await db.documents.toArray();
  expect(row?.title).toBe('Imported');
  await waitFor(() => {
    expect(router.state.location.pathname).toBe(`/documents/${row?.id}`);
  });
  expect(screen.queryByText(/Some content wasn't imported/)).toBeNull();
});

test('a file with images opens with the banner', async () => {
  renderApp(db, '/');
  await screen.findByRole('navigation', { name: 'Main' });
  pick(fileInput(rail()), page('<p>Hi</p><img src="x.png">'));
  expect(await screen.findByText("Some content wasn't imported: images.")).toBeTruthy();
});

test('an error shows under the button', async () => {
  renderApp(db, '/');
  await screen.findByRole('navigation', { name: 'Main' });
  pick(fileInput(rail()), new File(['just text'], 'a.txt', { type: 'text/plain' }));
  const alert = await within(rail()).findByRole('alert');
  expect(alert.textContent).toBe('Choose an .html file');
  expect(await db.documents.count()).toBe(0);
});

test('a second import while one runs does nothing', async () => {
  renderApp(db, '/');
  await screen.findByRole('navigation', { name: 'Main' });
  const input = fileInput(rail());
  pick(input, page('<p>one</p>', 'One'));
  pick(input, page('<p>two</p>', 'Two'));
  await waitFor(async () => {
    expect(await db.documents.count()).toBe(1);
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect((await db.documents.toArray()).map((row) => row.title)).toEqual(['One']);
});

test('while importing, the button says so', async () => {
  renderApp(db, '/');
  await screen.findByRole('navigation', { name: 'Main' });
  pick(fileInput(rail()), page('<p>x</p>'));
  const busy = within(rail()).getByRole('button', { name: 'Importing…' });
  expect(busy.getAttribute('aria-disabled')).toBe('true');
});

test('on a phone, Import is in the drawer', async () => {
  installMatchMedia(false, 375);
  await createDocument(db, { title: 'Plan' });
  renderApp(db, '/');
  await screen.findByRole('link', { name: 'Plan' });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  expect(within(rail()).getByRole('button', { name: 'Import' })).toBeTruthy();
});

test('on a phone, importing closes the drawer over the new document', async () => {
  installMatchMedia(false, 375);
  await createDocument(db, { title: 'Plan' });
  const { router } = renderApp(db, '/');
  await screen.findByRole('link', { name: 'Plan' });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  pick(fileInput(rail()), page('<p>Hi</p><img src="x.png">'));
  await waitFor(() => {
    expect(router.state.location.pathname).toMatch(/^\/documents\//);
  });
  await waitFor(() => {
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  });
  expect(document.querySelector('.app-page')?.hasAttribute('inert')).toBe(false);
  expect(await screen.findByText("Some content wasn't imported: images.")).toBeTruthy();
});

test('on a phone, a refused file leaves the drawer open with the reason', async () => {
  installMatchMedia(false, 375);
  await createDocument(db, { title: 'Plan' });
  renderApp(db, '/');
  await screen.findByRole('link', { name: 'Plan' });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  pick(fileInput(rail()), new File(['just text'], 'a.txt', { type: 'text/plain' }));
  expect((await within(rail()).findByRole('alert')).textContent).toBe('Choose an .html file');
});

test('the empty state offers Import beside New document', async () => {
  renderApp(db, '/');
  await screen.findByRole('heading', { name: 'Start your first document' });
  const empty = document.querySelector('.list-empty');
  if (!(empty instanceof HTMLElement)) throw new Error('no empty state');
  expect(within(empty).getByRole('button', { name: 'Import' })).toBeTruthy();
});
