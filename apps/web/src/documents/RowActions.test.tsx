import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  createDocument,
  setArchived,
  setStarred,
  type LocalDatabase,
} from '@coauthor/sync';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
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

/** Creates documents so that the lists show them in this order, newest first. */
async function documents(...titles: string[]): Promise<Uuid[]> {
  const ids: Uuid[] = [];
  for (const [age, title] of titles.entries()) {
    const id = await createDocument(db, { title });
    // A second apart: documents created in the same millisecond have no set order.
    const createdAt = new Date(Date.UTC(2026, 11, 1) - age * 1000).toISOString();
    await db.documents.update(id, { createdAt });
    ids.push(id);
  }
  return ids;
}

const more = (title: string) =>
  screen.findByRole('button', { name: `More actions for "${title}"` });

async function choose(title: string, entry: string) {
  fireEvent.click(await more(title));
  fireEvent.click(screen.getByRole('menuitem', { name: entry }));
}

/** The titles the list shows; none once it is empty. */
const shown = () =>
  within(screen.getByRole('main'))
    .queryAllByRole('button', { name: /^More actions for/ })
    .map((button) => /"(.*)"/.exec(button.getAttribute('aria-label') ?? '')?.[1]);

const focused = () => document.activeElement;

/** Waits for focus: it moves in an effect, which can run a moment after the list changes. */
const focusReaches = (name: string, role = 'button') =>
  waitFor(() => {
    expect(focused()).toBe(screen.getByRole(role, { name }));
  });

test('starring keeps the row and focus, and says so', async () => {
  const [, b] = await documents('C', 'B', 'A');
  renderApp(db, '/');
  await choose('B', 'Star');

  expect(await screen.findByText('Starred "B"')).toBeTruthy();
  expect(await db.documentUserState.get([userId, b ?? ''])).toMatchObject({ starred: true });
  expect(shown()).toEqual(['C', 'B', 'A']);
  expect(focused()).toBe(await more('B'));
});

test('unstarring outside Starred keeps the row', async () => {
  const [, b] = await documents('C', 'B', 'A');
  await setStarred(db, b ?? '', true);
  renderApp(db, '/');
  await choose('B', 'Unstar');

  expect(await screen.findByText('Unstarred "B"')).toBeTruthy();
  expect(shown()).toEqual(['C', 'B', 'A']);
  expect(focused()).toBe(await more('B'));
});

describe('a row that leaves', () => {
  test('archiving moves focus to the row that took its place', async () => {
    await documents('C', 'B', 'A');
    renderApp(db, '/');
    await choose('B', 'Archive');

    expect(await screen.findByText('Archived "B"')).toBeTruthy();
    await waitFor(() => {
      expect(shown()).toEqual(['C', 'A']);
    });
    await focusReaches('More actions for "A"');
  });

  test('archiving the last row moves focus to the one before', async () => {
    await documents('C', 'B', 'A');
    renderApp(db, '/');
    await choose('A', 'Archive');

    await waitFor(() => {
      expect(shown()).toEqual(['C', 'B']);
    });
    await focusReaches('More actions for "B"');
  });

  test('archiving the only row moves focus to the heading', async () => {
    await documents('A');
    renderApp(db, '/');
    await choose('A', 'Archive');

    await screen.findByRole('heading', { name: 'All your documents are archived' });
    await focusReaches('All documents', 'heading');
    // Said even though the list is gone.
    expect(await screen.findByText('Archived "A"')).toBeTruthy();
  });

  test('focus follows the rows a search shows', async () => {
    // Plan 1's place in the whole list is another than among the rows shown.
    await documents('Other', 'Plan 1', 'Plan 2', 'Plan 3');
    renderApp(db, '/');
    await more('Plan 1');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'plan' } });
    await choose('Plan 1', 'Archive');

    await waitFor(() => {
      expect(shown()).toEqual(['Plan 2', 'Plan 3']);
    });
    await focusReaches('More actions for "Plan 2"');
  });

  test('focus the user moved is left alone', async () => {
    await documents('C', 'B', 'A');
    renderApp(db, '/');
    await choose('B', 'Archive');
    const search = screen.getByRole('searchbox');
    search.focus();

    await waitFor(() => {
      expect(shown()).toEqual(['C', 'A']);
    });
    expect(focused()).toBe(search);
  });

  test('unstarring in Starred takes the row away', async () => {
    for (const id of await documents('C', 'B', 'A')) await setStarred(db, id, true);
    renderApp(db, '/starred');
    await choose('B', 'Unstar');

    expect(await screen.findByText('Unstarred "B"')).toBeTruthy();
    await waitFor(() => {
      expect(shown()).toEqual(['C', 'A']);
    });
    await focusReaches('More actions for "A"');
  });

  test('unarchiving in Archived takes the row away', async () => {
    for (const id of await documents('C', 'B', 'A')) await setArchived(db, id, true);
    renderApp(db, '/archived');
    await choose('B', 'Unarchive');

    expect(await screen.findByText('Unarchived "B"')).toBeTruthy();
    await waitFor(() => {
      expect(shown()).toEqual(['C', 'A']);
    });
    await focusReaches('More actions for "A"');
  });
});

test('an untitled document is named as the list names it', async () => {
  await documents('');
  renderApp(db, '/');
  await choose('Untitled document', 'Star');
  expect(await screen.findByText('Starred "Untitled document"')).toBeTruthy();
});

describe('a failed write', () => {
  test('says so, and clears at the next action', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await documents('C', 'B', 'A');
    renderApp(db, '/');
    await more('B');
    vi.spyOn(db.documentUserState, 'put').mockRejectedValueOnce(new Error('disk full'));

    await choose('B', 'Archive');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Couldn\'t archive "B". Try again.',
    );
    expect(shown()).toEqual(['C', 'B', 'A']);
    expect(screen.queryByText('Archived "B"')).toBeNull();
    expect(warn).toHaveBeenCalled();

    await choose('B', 'Archive');
    await waitFor(() => {
      expect(shown()).toEqual(['C', 'A']);
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('says so for a document gone from the device', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await documents('B');
    renderApp(db, '/');
    await more('B');
    vi.spyOn(db.documents, 'get').mockResolvedValueOnce(undefined);

    await choose('B', 'Star');
    expect((await screen.findByRole('alert')).textContent).toBe('Couldn\'t star "B". Try again.');
  });
});
