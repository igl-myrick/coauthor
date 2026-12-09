import 'fake-indexeddb/auto';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { uuidv7 } from '@coauthor/shared';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';

let db: LocalDatabase;

beforeEach(async () => {
  db = testDatabase();
  await bindUser(db, uuidv7());
});

afterEach(async () => {
  await db.delete();
});

const rail = () => screen.getByRole('navigation', { name: 'Main' });
const openNavigation = () => screen.getByRole('button', { name: 'Open navigation' });

test('desktop shows the expanded rail with All documents current', async () => {
  renderApp(db, '/');

  const link = await screen.findByRole('link', { name: 'All documents' });
  expect(rail().getAttribute('data-collapsed')).toBe('false');
  expect(link.getAttribute('aria-current')).toBe('page');
  expect(
    within(screen.getByRole('main')).getByRole('heading', { level: 1, name: 'All documents' }),
  ).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Open navigation' })).toBeNull();
});

test('collapsing is remembered on this device', async () => {
  renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: 'Collapse navigation' }));

  expect(rail().getAttribute('data-collapsed')).toBe('true');
  expect(screen.getByRole('button', { name: 'Expand navigation' })).toBeDefined();
  // Collapsed, the link keeps its name.
  expect(screen.getByRole('link', { name: 'All documents' })).toBeDefined();

  cleanup();
  renderApp(db, '/');
  await screen.findByRole('link', { name: 'All documents' });
  expect(rail().getAttribute('data-collapsed')).toBe('true');
});

test('a tablet starts collapsed', async () => {
  installMatchMedia(false, 900);
  renderApp(db, '/');
  await screen.findByRole('link', { name: 'All documents' });
  expect(rail().getAttribute('data-collapsed')).toBe('true');
});

test('a phone hides the rail behind Open navigation', async () => {
  installMatchMedia(false, 375);
  renderApp(db, '/');
  await screen.findByRole('heading', { level: 1, name: 'All documents' });

  expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  expect(openNavigation().getAttribute('aria-expanded')).toBe('false');

  fireEvent.click(openNavigation());

  expect(openNavigation().getAttribute('aria-expanded')).toBe('true');
  expect(rail().getAttribute('data-collapsed')).toBe('false');
  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'All documents' }));
  expect(screen.queryByRole('button', { name: 'Collapse navigation' })).toBeNull();
});

test('the drawer closes on Escape and focus returns to Open navigation', async () => {
  installMatchMedia(false, 375);
  renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));

  fireEvent.keyDown(screen.getByRole('link', { name: 'All documents' }), { key: 'Escape' });

  expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  expect(document.activeElement).toBe(openNavigation());
});

test('the drawer closes when a link is chosen', async () => {
  installMatchMedia(false, 375);
  renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));

  fireEvent.click(screen.getByRole('link', { name: 'All documents' }));

  expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
});

test('the drawer closes when the backdrop is tapped and focus returns to Open navigation', async () => {
  installMatchMedia(false, 375);
  renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));

  fireEvent.click(screen.getByRole('button', { name: 'Close navigation' }));

  expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  expect(document.activeElement).toBe(openNavigation());
});

test('the drawer closes when the window leaves the phone width', async () => {
  const media = installMatchMedia(false, 375);
  renderApp(db, '/');
  fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));

  act(() => {
    media.setWidth(1280);
  });
  expect(rail().getAttribute('data-collapsed')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Close navigation' })).toBeNull();

  act(() => {
    media.setWidth(375);
  });
  expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  expect(openNavigation().getAttribute('aria-expanded')).toBe('false');
});

test('the status line holds the sign-in-ended notice', async () => {
  const { sessionStatus } = renderApp(db, '/');
  await screen.findByRole('link', { name: 'All documents' });
  const status = within(rail()).getByRole('status');
  expect(status.textContent).toBe('');

  act(() => {
    sessionStatus.setState({ hasSession: false });
  });

  expect(status.textContent).toContain(
    "Your sign-in has ended, so changes aren't syncing. They're kept on this device.",
  );
  expect(within(status).getByRole('link', { name: 'Sign in again' })).toBeDefined();
});

test('while the drawer is open, the page behind it is inert', async () => {
  installMatchMedia(false, 375);
  renderApp(db, '/');
  await screen.findByRole('heading', { level: 1, name: 'All documents' });
  expect(screen.getByRole('main').closest('[inert]')).toBeNull();

  fireEvent.click(openNavigation());

  expect(screen.getByRole('main').closest('[inert]')).not.toBeNull();
  expect(screen.getByRole('banner', { hidden: true }).closest('[inert]')).not.toBeNull();
  expect(rail().closest('[inert]')).toBeNull();
});
