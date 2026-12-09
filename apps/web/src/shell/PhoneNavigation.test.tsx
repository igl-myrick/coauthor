import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import { createSessionStatusStore } from '../auth/session-status';
import type { RouterContext } from '../router';
import { installMatchMedia } from '../test/match-media';
import { PhoneMenuButton } from './PhoneMenuButton';
import { PhoneNavigation } from './PhoneNavigation';

beforeEach(() => {
  installMatchMedia(false, 375);
});

/**
 * A router with two pages inside `PhoneNavigation`: `/` uses the shell's top bar, `/own`
 * draws its own (`staticData.ownTopBar`) with the shared menu button.
 */
function renderPhoneNavigation(path: string) {
  const root = createRootRouteWithContext<RouterContext>()({
    component: () => (
      <PhoneNavigation phone account={null}>
        <Outlet />
      </PhoneNavigation>
    ),
  });
  const plain = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => <h1>Plain page</h1>,
  });
  const own = createRoute({
    getParentRoute: () => root,
    path: '/own',
    staticData: { ownTopBar: true },
    component: () => (
      <header>
        <PhoneMenuButton />
        <h1>Own page</h1>
      </header>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([plain, own]),
    history: createMemoryHistory({ initialEntries: [path] }),
    // Only the sign-in notice in the rail reads the context; the rest is never touched here.
    context: { sessionStatus: createSessionStatusStore() } as unknown as RouterContext,
  });
  render(<RouterProvider router={router} />);
}

const menuButtons = () => screen.queryAllByRole('button', { name: 'Open navigation' });

test('a plain page keeps the shell top bar', async () => {
  renderPhoneNavigation('/');
  await screen.findByRole('heading', { name: 'Plain page' });
  expect(menuButtons()).toHaveLength(1);
  expect(screen.getByText('coauthor')).toBeDefined();
});

test('a page with its own top bar shows one menu button and no shell brand', async () => {
  renderPhoneNavigation('/own');
  await screen.findByRole('heading', { name: 'Own page' });
  expect(menuButtons()).toHaveLength(1);
  expect(screen.queryByText('coauthor')).toBeNull();
});

test("the page's menu button opens the drawer and Escape returns focus to it", async () => {
  renderPhoneNavigation('/own');
  await screen.findByRole('heading', { name: 'Own page' });
  const button = screen.getByRole('button', { name: 'Open navigation' });

  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const link = screen.getByRole('link', { name: 'All documents' });

  fireEvent.keyDown(link, { key: 'Escape' });
  expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open navigation' }));
});
