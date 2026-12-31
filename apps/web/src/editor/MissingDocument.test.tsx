import 'fake-indexeddb/auto';
import { uuidv7 } from '@coauthor/shared';
import { bindUser, clearLocalData } from '@coauthor/sync';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { testDatabase } from '../test/render-app';
import { MissingDocument } from './MissingDocument';

const HEADING = 'You no longer have access to this document';

test('after a sign-out, the same user signing back in is not told they lost access', async () => {
  const db = testDatabase();
  const userId = uuidv7();
  await bindUser(db, userId);
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  // The guard would move the tab; here signing back in comes first.
  const invalidate = vi.spyOn(router, 'invalidate').mockResolvedValue();
  render(
    <RouterContextProvider router={router}>
      <MissingDocument db={db} userId={userId} lastSeen={{ title: 'Theirs', role: 'editor' }} />
    </RouterContextProvider>,
  );
  await screen.findByRole('heading', { name: HEADING });

  await act(() => clearLocalData(db, userId));
  await waitFor(() => {
    expect(screen.queryByRole('heading', { name: HEADING })).toBeNull();
  });
  expect(invalidate).toHaveBeenCalledTimes(1);
  await act(() => bindUser(db, userId));

  await screen.findByText("This document isn't on this device.");
  expect(screen.queryByRole('heading', { name: HEADING })).toBeNull();
  await db.delete();
});
