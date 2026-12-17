import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  createDocument,
  setArchived,
  setStarred,
  trashDocument,
  restoreDocument,
  type LocalDatabase,
} from '@coauthor/sync';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { renderApp, testDatabase } from '../test/render-app';
import { putGrant } from '../test/seed';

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

/** How many entries with this op wait in the outbox. */
const queued = async (op: string) =>
  (await db.outbox.toArray()).filter((entry) => entry.op === op).length;

/** Documents in Trash, shown there in this order: each trashed a second before the last. */
async function trashed(...titles: string[]): Promise<Uuid[]> {
  const ids = await documents(...titles);
  for (const [age, id] of ids.entries()) {
    await trashDocument(db, id);
    const deletedAt = new Date(Date.UTC(2026, 11, 2) - age * 1000).toISOString();
    await db.documents.update(id, { deletedAt });
  }
  await db.outbox.clear();
  return ids;
}

const dialog = () => screen.queryByRole('alertdialog');
const answer = (name: string) => {
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name }));
};

const RESTORABLE = "You can restore it within 30 days. After that, it's deleted forever.";
const OTHERS = "People you've shared it with won't be able to open it unless you restore it.";

describe('Move to trash', () => {
  test('asks first, even for a document nobody else has', async () => {
    const [, b] = await documents('C', 'B', 'A');
    renderApp(db, '/');
    await choose('B', 'Move to trash');

    const asked = screen.getByRole('alertdialog', { name: 'Move "B" to Trash?' });
    expect(within(asked).getByText(RESTORABLE)).toBeTruthy();
    expect(within(asked).queryByText(OTHERS)).toBeNull();
    expect(await db.documents.get(b ?? '')).toMatchObject({ deletedAt: null });
    expect(await queued('document.trash')).toBe(0);
  });

  test("a shared document's dialog says others lose it", async () => {
    const [, b] = await documents('C', 'B', 'A');
    await putGrant(db, b ?? '', uuidv7(), 'viewer');
    renderApp(db, '/');
    await choose('B', 'Move to trash');

    const asked = screen.getByRole('alertdialog');
    expect(within(asked).getByText(OTHERS)).toBeTruthy();
    expect(within(asked).getByText(RESTORABLE)).toBeTruthy();
  });

  test('confirming moves it to Trash', async () => {
    const [, b] = await documents('C', 'B', 'A');
    renderApp(db, '/');
    await choose('B', 'Move to trash');
    answer('Move to trash');

    expect(dialog()).toBeNull();
    expect(await screen.findByText('Moved "B" to Trash')).toBeTruthy();
    await waitFor(() => {
      expect(shown()).toEqual(['C', 'A']);
    });
    expect((await db.documents.get(b ?? ''))?.deletedAt).not.toBeNull();
    expect(await queued('document.trash')).toBe(1);
    await focusReaches('More actions for "A"');
  });

  test('canceling changes nothing', async () => {
    await documents('C', 'B', 'A');
    renderApp(db, '/');
    await choose('B', 'Move to trash');
    answer('Cancel');

    expect(dialog()).toBeNull();
    expect(shown()).toEqual(['C', 'B', 'A']);
    expect(focused()).toBe(await more('B'));
    expect(await queued('document.trash')).toBe(0);
  });

  test('in a search it keeps the search', async () => {
    await documents('Other', 'Plan 1', 'Plan 2');
    renderApp(db, '/');
    await more('Plan 1');
    const search = screen.getByRole<HTMLInputElement>('searchbox');
    fireEvent.change(search, { target: { value: 'plan' } });
    await choose('Plan 1', 'Move to trash');
    answer('Move to trash');

    await waitFor(() => {
      expect(shown()).toEqual(['Plan 2']);
    });
    expect(search.value).toBe('plan');
    await focusReaches('More actions for "Plan 2"');
  });

  test('its dialog closes without acting when the document goes', async () => {
    const [, b] = await documents('C', 'B', 'A');
    renderApp(db, '/');
    await choose('B', 'Move to trash');
    await act(() => trashDocument(db, b ?? ''));

    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(await queued('document.trash')).toBe(1);
    await focusReaches('More actions for "A"');
  });

  test('the Delete forever dialog closes without acting when the document is restored', async () => {
    const [, b] = await documents('C', 'B', 'A');
    await act(() => trashDocument(db, b ?? ''));
    renderApp(db, '/trash');
    await choose('B', 'Delete forever');
    await act(() => restoreDocument(db, b ?? ''));

    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(await queued('document.purge')).toBe(0);
    expect((await db.documents.get(b ?? ''))?.deletedAt).toBeNull();
    await focusReaches('Trash', 'heading');
  });

  test('its dialog closes when the user stops being the owner', async () => {
    const [, b] = await documents('C', 'B', 'A');
    renderApp(db, '/');
    await choose('B', 'Move to trash');
    await act(() =>
      db.accessGrants.update(['document', b ?? '', 'user', userId], { role: 'editor' }),
    );

    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(shown()).toEqual(['C', 'B', 'A']);
    expect(await queued('document.trash')).toBe(0);
  });

  test("its dialog closes without acting when the document's create is rejected", async () => {
    const [, b] = await documents('C', 'B', 'A');
    await db.outbox.clear();
    renderApp(db, '/');
    await choose('B', 'Move to trash');
    await act(() =>
      db.documents.update(b ?? '', { syncState: 'conflict', conflictReason: 'invalid' }),
    );

    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(shown()).toEqual(['C', 'B', 'A']);
    expect(await queued('document.trash')).toBe(0);
  });

  test('names an untitled document as the list does', async () => {
    await documents('');
    renderApp(db, '/');
    await choose('Untitled document', 'Move to trash');
    expect(
      screen.getByRole('alertdialog', { name: 'Move "Untitled document" to Trash?' }),
    ).toBeTruthy();
  });
});

test('Restore acts at once', async () => {
  const [, b] = await trashed('C', 'B', 'A');
  renderApp(db, '/trash');
  await choose('B', 'Restore');

  expect(dialog()).toBeNull();
  expect(await screen.findByText('Restored "B"')).toBeTruthy();
  await waitFor(() => {
    expect(shown()).toEqual(['C', 'A']);
  });
  expect(await db.documents.get(b ?? '')).toMatchObject({ deletedAt: null, deletedBy: null });
  await focusReaches('More actions for "A"');
});

test('Delete forever asks, then closes the content before purging', async () => {
  const [, b] = await trashed('C', 'B', 'A');
  const { content } = renderApp(db, '/trash');
  let rowAtDiscard: Promise<unknown> | undefined;
  const discard = content.manager.discard.bind(content.manager);
  vi.spyOn(content.manager, 'discard').mockImplementation((id) => {
    rowAtDiscard = db.documents.get(id);
    discard(id);
  });
  await choose('B', 'Delete forever');

  const asked = screen.getByRole('alertdialog', { name: 'Delete "B" forever?' });
  expect(
    within(asked).getByText(
      "It will be deleted for everyone, on every device. This can't be undone.",
    ),
  ).toBeTruthy();
  expect(await db.documents.get(b ?? '')).toBeDefined();
  expect(content.calls).not.toContain(`discard:${b}`);
  answer('Delete forever');

  expect(await screen.findByText('Deleted "B" forever')).toBeTruthy();
  await waitFor(() => {
    expect(shown()).toEqual(['C', 'A']);
  });
  expect(await db.documents.get(b ?? '')).toBeUndefined();
  expect(await queued('document.purge')).toBe(1);
  expect(content.calls).toContain(`discard:${b}`);
  expect(await rowAtDiscard).toBeDefined();
  await focusReaches('More actions for "A"');
});

test.each([
  ['/', 'Move to trash', true, 'put', 'Couldn\'t move "B" to Trash. Try again.'],
  ['/trash', 'Restore', false, 'put', 'Couldn\'t restore "B". Try again.'],
  ['/trash', 'Delete forever', true, 'delete', 'Couldn\'t delete "B". Try again.'],
] as const)('in %s, a failed %s says so', async (path, entry, asks, write, message) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await (path === '/' ? documents : trashed)('C', 'B', 'A');
  renderApp(db, path);
  await more('B');
  vi.spyOn(db.documents, write).mockRejectedValueOnce(new Error('disk full'));
  await choose('B', entry);
  if (asks) answer(entry);

  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(shown()).toEqual(['C', 'B', 'A']);
});
