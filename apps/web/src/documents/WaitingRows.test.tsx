import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { bindUser, type LocalDatabase } from '@coauthor/sync';
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { formatLastEdited } from '../list/last-edited';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';
import { putDocument, putGrant, putRejectedRename } from '../test/seed';
import waitingBadgeCss from './WaitingBadge.css?raw';

// Spied on to see a list render: every row asks for its time.
vi.mock('../list/last-edited', { spy: true });

let db: LocalDatabase;
let userId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
});

afterEach(async () => {
  vi.clearAllMocks();
  await db.delete();
});

async function own(title: string, deletedAt: string | null = null): Promise<Uuid> {
  const { id } = await putDocument(db, { title, deletedAt });
  await putGrant(db, id, userId, 'owner');
  return id;
}

const row = async (title: string) =>
  (await screen.findByRole('link', { name: title })).closest('li')!;
/** The badge's words, of the rows that have one. */
const badges = () => screen.queryAllByText('Waiting').map((badge) => badge.textContent);

test("a counted document's row says it is waiting to sync", async () => {
  const id = await own('B');
  const { syncStatus } = renderApp(db, '/');
  await row('B');
  act(() => {
    syncStatus.set('offline', [id]);
  });

  const badge = screen.getByText('Waiting');
  expect((await row('B')).contains(badge)).toBe(true);
  expect(badge.textContent).toBe('Waiting to sync');
  expect(screen.getByText('to sync').className).toBe('sr-only');
  expect(badge.closest('button')).toBeNull();
});

test("other rows don't", async () => {
  const id = await own('B');
  await own('C');
  const { syncStatus } = renderApp(db, '/');
  await row('C');
  act(() => {
    syncStatus.set('offline', [id]);
  });

  expect(badges()).toEqual(['Waiting to sync']);
  expect((await row('C')).textContent).not.toContain('Waiting');
});

test('"Not saved" takes the slot when both apply', async () => {
  const id = await own('B');
  await putRejectedRename(db, id, 'Mine');
  const { syncStatus } = renderApp(db, '/');
  await screen.findByRole('button', { name: 'Not saved: "B"' });
  act(() => {
    syncStatus.set('offline', [id]);
  });

  expect(screen.getByRole('button', { name: 'Not saved: "B"' })).toBeTruthy();
  expect(badges()).toEqual([]);
});

test('the badge goes when the document is no longer counted', async () => {
  const id = await own('B');
  const { syncStatus } = renderApp(db, '/');
  await row('B');
  act(() => {
    syncStatus.set('offline', [id]);
  });
  expect(badges()).toEqual(['Waiting to sync']);

  act(() => {
    syncStatus.set('synced');
  });
  await waitFor(() => {
    expect(badges()).toEqual([]);
  });
});

test('it shows in Trash', async () => {
  const id = await own('B', '2026-12-01T09:00:00.000Z');
  const { syncStatus } = renderApp(db, '/trash');
  await row('B');
  act(() => {
    syncStatus.set('offline', [id]);
  });
  expect(badges()).toEqual(['Waiting to sync']);
});

test('it shows on a phone', async () => {
  installMatchMedia(false, 375);
  const id = await own('B');
  const { syncStatus } = renderApp(db, '/');
  expect((await row('B')).getAttribute('data-layout')).toBe('phone');
  act(() => {
    syncStatus.set('offline', [id]);
  });
  expect(badges()).toEqual(['Waiting to sync']);
});

test('a list renders again when what is counted changes, not when only the kind does', async () => {
  const id = await own('B');
  const { syncStatus } = renderApp(db, '/');
  await row('B');
  act(() => {
    syncStatus.set('offline', [id]);
  });
  vi.mocked(formatLastEdited).mockClear();

  act(() => {
    syncStatus.set('syncing', [id]);
  });
  act(() => {
    syncStatus.set('synced', [id]);
  });
  expect(formatLastEdited).not.toHaveBeenCalled();

  // The spy does see the list render.
  act(() => {
    syncStatus.set('synced');
  });
  expect(formatLastEdited).toHaveBeenCalled();
});

test('a click on the badge opens the document, as on the rest of the row', () => {
  // jsdom doesn't hit-test. The slot sits above the row's link, so the slot lets clicks
  // through, not only the badge in it.
  const rule = /\.item-row-badge:has\(> \.waiting-badge\)\s*\{([^}]*)\}/.exec(waitingBadgeCss);
  expect(rule?.[1]).toMatch(/pointer-events:\s*none/);
});
