import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { useSelectedThread } from './use-selected-thread';

/** The hook on a document's route, at `?comment=first`. */
async function openAtFirst() {
  let select: (threadId: string | null) => void = () => undefined;
  function Page() {
    const thread = useSelectedThread();
    select = thread.select;
    return <p>Selected: {thread.selected ?? 'none'}</p>;
  }
  const root = createRootRoute();
  const signedIn = createRoute({ getParentRoute: () => root, id: '_signed-in' });
  const page = createRoute({
    getParentRoute: () => signedIn,
    path: 'documents/$documentId',
    component: Page,
  });
  const router = createRouter({
    routeTree: root.addChildren([signedIn.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ['/documents/one?comment=first'] }),
  });
  // The app's router type is registered for the whole program; this one has only the one route.
  render(<RouterProvider router={router as never} />);
  await screen.findByText('Selected: first');
  return {
    router,
    select: (threadId: string | null) => {
      select(threadId);
    },
  };
}

test('selecting a thread, and going back to it before the screen follows, ends on it', async () => {
  const { router, select } = await openAtFirst();
  act(() => {
    select('second');
    select('first');
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(router.history.location.search).toBe('?comment=first');
  expect(screen.getByText('Selected: first')).toBeTruthy();

  act(() => {
    select(null);
  });
  expect(await screen.findByText('Selected: none')).toBeTruthy();
});

test('selecting the thread the URL already names does not navigate', async () => {
  const { router, select } = await openAtFirst();
  const navigate = vi.spyOn(router, 'navigate');
  act(() => {
    select('first');
  });
  expect(navigate).not.toHaveBeenCalled();
  act(() => {
    select('second');
    select('second');
  });
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(await screen.findByText('Selected: second')).toBeTruthy();
});
