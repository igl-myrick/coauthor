import 'fake-indexeddb/auto';
import { uuidv7, type ShareLinkRow, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  createDocument,
  type AccessGrantRecord,
  type LocalDatabase,
} from '@coauthor/sync';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { announcement, openShareLinks, shareLinkRow } from '../test/open-share-dialog';
import { testDatabase } from '../test/render-app';
import { putGrant } from '../test/seed';
import { shortDate } from './short-date';

let db: LocalDatabase;
let documentId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  const userId = uuidv7();
  await bindUser(db, userId);
  documentId = await createDocument(db, { title: 'Notes' });
  // Created and synced a while ago, so nothing on it is waiting.
  await db.accessGrants.update(['document', documentId, 'user', userId], { syncState: 'synced' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  await db.delete();
});

/** Someone with access through `link`. */
async function join(link: ShareLinkRow, over: Partial<AccessGrantRecord> = {}): Promise<Uuid> {
  const principalId = uuidv7();
  await putGrant(db, documentId, principalId, link.role);
  await db.accessGrants.update(['document', documentId, 'user', principalId], {
    sourceLinkId: link.id,
    ...over,
  });
  return principalId;
}

const date = (at: string | null) => shortDate(at!, new Date());
const rows = async () =>
  within(await screen.findByRole('list', { name: 'Share links' })).getAllByRole('listitem');
const moreName = (link: ShareLinkRow) =>
  `More actions for the ${link.role} link created ${date(link.created_at)}`;
const more = (link: ShareLinkRow) => screen.findByRole('button', { name: moreName(link) });
async function chooseRevoke(link: ShareLinkRow) {
  const button = await more(link);
  button.focus();
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Revoke link' }));
}
async function askToRevoke(link: ShareLinkRow) {
  await chooseRevoke(link);
  return screen.findByRole('alertdialog', { name: `Revoke this ${link.role} link?` });
}
async function revoke(link: ShareLinkRow) {
  const dialog = await askToRevoke(link);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke link' }));
}

test('rows show role, dates and how many joined', async () => {
  const expiring = shareLinkRow(documentId);
  const forever = shareLinkRow(documentId, { role: 'commenter', days: null });
  const expired = shareLinkRow(documentId, { role: 'editor', days: -1 });
  for (let i = 0; i < 3; i++) await join(expiring);
  await join(expired);
  await openShareLinks(db, documentId, [expiring, forever, expired]);
  await waitFor(async () => {
    expect((await rows()).map((row) => row.textContent)).toEqual([
      `Viewer linkCreated ${date(expiring.created_at)} · Expires ${date(expiring.expires_at)} · 3 joined`,
      `Commenter linkCreated ${date(forever.created_at)} · No expiry`,
      `Editor linkCreated ${date(expired.created_at)} · Expired · 1 joined`,
    ]);
  });
  expect(screen.getByText('Anyone who signs in through a link gets its role.')).toBeTruthy();
});

test('the icon-only menu button has a tooltip in the words of its name', async () => {
  const link = shareLinkRow(documentId);
  await openShareLinks(db, documentId, [link]);
  expect((await more(link)).title).toBe(moreName(link));
});

test('hides an expired link nobody joined through', async () => {
  const live = shareLinkRow(documentId);
  await openShareLinks(db, documentId, [shareLinkRow(documentId, { days: -1 }), live]);
  expect(await rows()).toHaveLength(1);
  expect(await more(live)).toBeTruthy();
});

test('shows the heading and button with no links', async () => {
  await openShareLinks(db, documentId, []);
  expect(await screen.findByRole('heading', { name: 'Share links' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Create link' })).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Share links' })).toBeNull();
});

test('goes when the owner transfers the document', async () => {
  const { calls } = await openShareLinks(db, documentId, [shareLinkRow(documentId)]);
  await rows();
  const [own] = await db.accessGrants.toArray();
  await act(async () => {
    await db.accessGrants.bulkPut([
      { ...own!, role: 'editor' },
      { ...own!, id: uuidv7(), principalId: uuidv7(), role: 'owner' },
    ]);
  });
  await screen.findByRole('dialog', { name: 'People with access to "Notes"' });
  expect(screen.queryByRole('heading', { name: 'Share links' })).toBeNull();
  expect(calls('list_share_links')).toHaveLength(1);
});

test.each([
  [
    3,
    "The link will stop working, and 3 people who joined through it will lose access right away. Changes they haven't synced yet won't be saved.To keep someone, change their role first.",
  ],
  [
    1,
    "The link will stop working, and 1 person who joined through it will lose access right away. Changes they haven't synced yet won't be saved.To keep someone, change their role first.",
  ],
  [0, 'The link will stop working. Anyone who has just joined through it will lose access.'],
])('with %i joined, Revoke link asks first and says who loses access', async (count, body) => {
  const link = shareLinkRow(documentId);
  for (let i = 0; i < count; i++) await join(link);
  const { calls } = await openShareLinks(db, documentId, [link]);
  if (count > 0) await screen.findByText(new RegExp(`${count} joined`));
  const dialog = await askToRevoke(link);
  expect([...dialog.querySelectorAll('p')].map((p) => p.textContent).join('')).toBe(body);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(calls('revoke_share_link')).toEqual([]);
});

test('confirming revokes, announces, asks for a sync and moves focus', async () => {
  const [first, second, third] = [
    shareLinkRow(documentId, { role: 'viewer' }),
    shareLinkRow(documentId, { role: 'commenter' }),
    shareLinkRow(documentId, { role: 'editor' }),
  ];
  const { calls, syncNow } = await openShareLinks(db, documentId, [first, second, third]);
  const focused = async (element: () => Promise<HTMLElement>) => {
    const expected = await element();
    await waitFor(() => {
      expect(document.activeElement).toBe(expected);
    });
  };

  await revoke(first);
  await waitFor(() => {
    expect(announcement()).toContain('Revoked the viewer link');
  });
  expect(calls('revoke_share_link')).toEqual([{ p_link_id: first.id }]);
  expect(syncNow).toHaveBeenCalledTimes(1);
  await waitFor(async () => {
    expect(await rows()).toHaveLength(2);
  });
  await focused(() => more(second));

  await revoke(third);
  await waitFor(async () => {
    expect(await rows()).toHaveLength(1);
  });
  await focused(() => more(second));

  await revoke(second);
  await focused(() => screen.findByRole('button', { name: 'Create link' }));
});

const STILL_SYNCING = 'Role changes are still syncing. Try again in a moment.';

test('a role change that has not synced stops the revoke before it asks', async () => {
  const link = shareLinkRow(documentId);
  await join(link, { sourceLinkId: null, syncState: 'pending' });
  const { calls } = await openShareLinks(db, documentId, [link]);
  await chooseRevoke(link);
  expect((await screen.findByRole('alert')).textContent).toBe(STILL_SYNCING);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(calls('revoke_share_link')).toEqual([]);
});

test('a role change made while the confirmation is open stops the revoke too', async () => {
  const link = shareLinkRow(documentId);
  const person = await join(link);
  const { calls } = await openShareLinks(db, documentId, [link]);
  const dialog = await askToRevoke(link);
  await act(async () => {
    await db.accessGrants.update(['document', documentId, 'user', person], {
      sourceLinkId: null,
      syncState: 'pending',
    });
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke link' }));
  expect((await screen.findByRole('alert')).textContent).toBe(STILL_SYNCING);
  expect(calls('revoke_share_link')).toEqual([]);
});

test('a failed revoke keeps the row and says so', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const link = shareLinkRow(documentId);
  await openShareLinks(db, documentId, [link], {
    revoke_share_link: () => {
      throw new Error('boom');
    },
  });
  await revoke(link);
  expect((await screen.findByRole('alert')).textContent).toBe(
    "Couldn't revoke the link. Try again.",
  );
  expect(await rows()).toHaveLength(1);
});

test('a failed load offers Try again, and Create link still works', async () => {
  let broken = true;
  const link = shareLinkRow(documentId);
  await openShareLinks(db, documentId, [], {
    list_share_links: () => {
      if (broken) throw new Error('boom');
      return [link];
    },
  });
  expect(await screen.findByText("Couldn't load share links.")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create link' }).disabled).toBe(
    false,
  );
  broken = false;
  const retry = screen.getByRole('button', { name: 'Try again' });
  retry.focus();
  fireEvent.click(retry);
  expect(await rows()).toHaveLength(1);
  const button = await more(link);
  await waitFor(() => {
    expect(document.activeElement).toBe(button);
  });
});

test('offline keeps the list and disables Revoke link', async () => {
  const link = shareLinkRow(documentId);
  await openShareLinks(db, documentId, [link]);
  await rows();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
  fireEvent.click(await more(link));
  expect(
    (await screen.findByRole('menuitem', { name: 'Revoke link' })).getAttribute('aria-disabled'),
  ).toBe('true');
});

test('works on a phone', async () => {
  installMatchMedia(false, 375);
  const link = shareLinkRow(documentId);
  await openShareLinks(db, documentId, [link]);
  expect((await more(link)).closest('.share-dialog-person-controls')).not.toBeNull();
});
