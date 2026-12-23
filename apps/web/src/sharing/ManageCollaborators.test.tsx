import 'fake-indexeddb/auto';
import { uuidv7, type Role, type Uuid } from '@coauthor/shared';
import {
  bindUser,
  createDocument,
  type AccessGrantRecord,
  type LocalDatabase,
  type OutboxEntry,
  type ProfileRecord,
} from '@coauthor/sync';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { installMatchMedia } from '../test/match-media';
import { openShareLinks, shareLinkRow } from '../test/open-share-dialog';
import { renderApp, testDatabase } from '../test/render-app';
import { putRejectedChange } from '../test/seed';

let db: LocalDatabase;
let userId: Uuid;
let documentId: Uuid;
let ana: Uuid;
let ben: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
  documentId = await createDocument(db, { title: 'Notes' });
  [ana, ben] = [uuidv7(), uuidv7()];
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

const AT = '2026-12-01T09:00:00.000Z';

async function grant(principalId: Uuid, role: Role, overrides: Partial<AccessGrantRecord> = {}) {
  const owner = await db.accessGrants.get(['document', documentId, 'user', userId]);
  if (owner === undefined) throw new Error('no owner grant');
  await db.accessGrants.put({
    ...owner,
    id: uuidv7(),
    principalId,
    role,
    syncState: 'synced',
    ...overrides,
  });
}

async function profile(id: Uuid, displayName: string, overrides: Partial<ProfileRecord> = {}) {
  await db.profiles.put({
    id,
    displayName,
    email: `${displayName.split(' ')[0]?.toLowerCase() ?? 'x'}@example.com`,
    avatarUrl: null,
    createdAt: AT,
    updatedAt: AT,
    changeSeq: 1,
    deletedAt: null,
    ...overrides,
  });
}

/** Ana (editor) and Ben (viewer). */
async function seedPeople() {
  await profile(ana, 'Ana Diaz');
  await profile(ben, 'Ben Ito');
  await grant(ana, 'editor');
  await grant(ben, 'viewer');
}

async function open(rowCount: number) {
  const app = renderApp(db, '/', fakeSupabase());
  act(() => {
    app.uiStore.getState().openShare(documentId);
  });
  // Named by role: Share "Notes" for the owner, People with access to "Notes" for others.
  await screen.findByRole('dialog');
  await waitFor(() => {
    expect(within(people()).getAllByRole('listitem')).toHaveLength(rowCount);
  });
  return app;
}

const people = () => screen.getByRole('list', { name: 'People with access' });
const rowOf = (name: string) =>
  within(people()).getByText(name, { selector: '.share-dialog-person-name' }).closest('li')!;
const roleButton = (name: string) => screen.getByRole('button', { name: `Role for ${name}` });
/** Opens a row's role menu and chooses `label` (Editor, Commenter, Viewer). */
async function chooseRole(name: string, label: string) {
  fireEvent.click(roleButton(name));
  fireEvent.click(await screen.findByRole('menuitemradio', { name: label }));
}
const status = () =>
  screen
    .getAllByRole('status')
    .map((region) => region.textContent)
    .join('|');

async function lastEntry(): Promise<OutboxEntry | undefined> {
  return (await db.outbox.orderBy('createdAt').toArray()).at(-1);
}

async function askToRevoke(name: string) {
  // The people load apart from whatever the test waited for.
  const more = await screen.findByRole('button', { name: `More actions for ${name}` });
  more.focus();
  fireEvent.click(more);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Revoke access' }));
  return screen.findByRole('alertdialog', { name: `Revoke access for ${name}?` });
}

async function revoke(name: string) {
  const confirmation = await askToRevoke(name);
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Revoke access' }));
}

test("the owner's dialog is named Share and has no owner-only note", async () => {
  await seedPeople();
  await open(3);
  const dialog = screen.getByRole('dialog', { name: 'Share "Notes"' });
  expect(dialog.textContent).not.toContain('Only the owner can share this document.');
});

test("the owner's row has no controls", async () => {
  await seedPeople();
  await open(3);
  expect(within(rowOf('You')).queryByRole('button', { name: /^Role for / })).toBeNull();
  expect(within(rowOf('You')).getByText('Owner')).toBeTruthy();
});

test('after a rejected role change the person keeps their controls', async () => {
  await seedPeople();
  await putRejectedChange(db, documentId, {
    op: 'grant.set',
    payload: { id: uuidv7(), resourceId: documentId, principalId: ana, role: 'viewer' },
    reason: 'owner_rule',
  });
  await open(3);
  expect(roleButton('Ana Diaz').textContent).toBe('Editor');
  expect(screen.getByRole('dialog').textContent).not.toContain('Not saved');
});

test('changing a role writes grant.set and announces it', async () => {
  await seedPeople();
  await open(3);
  expect(roleButton('Ana Diaz').textContent).toBe('Editor');
  await chooseRole('Ana Diaz', 'Commenter');

  await waitFor(async () => {
    expect((await db.accessGrants.get(['document', documentId, 'user', ana]))?.role).toBe(
      'commenter',
    );
  });
  const entry = await lastEntry();
  expect(entry?.op).toBe('grant.set');
  expect(entry?.op === 'grant.set' && entry.payload.role).toBe('commenter');
  await waitFor(() => {
    expect(status()).toContain('Ana Diaz is now a commenter');
  });
  await waitFor(() => {
    expect(roleButton('Ana Diaz').textContent).toBe('Commenter');
  });
});

test('the role menu lists the three roles, the current one checked', async () => {
  await seedPeople();
  await open(3);
  fireEvent.click(roleButton('Ana Diaz'));
  const menu = await screen.findByRole('menu', { name: 'Role for Ana Diaz' });
  const radios = within(menu).getAllByRole('menuitemradio');
  expect(radios.map((radio) => radio.textContent)).toEqual(['Editor', 'Commenter', 'Viewer']);
  expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual([
    'true',
    'false',
    'false',
  ]);
  expect(document.activeElement).toBe(radios[0]);
  fireEvent.keyDown(radios[0]!, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(roleButton('Ana Diaz'));
});

test('choosing the current role writes nothing', async () => {
  await seedPeople();
  await open(3);
  const before = await db.outbox.count();
  await chooseRole('Ana Diaz', 'Editor');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await db.outbox.count()).toBe(before);
  expect(status()).not.toContain('Ana Diaz is now');
});

test('a pending grant can still be changed', async () => {
  await profile(ana, 'Ana Diaz');
  await grant(ana, 'editor', { syncState: 'pending' });
  await open(2);
  expect(roleButton('Ana Diaz')).toHaveProperty('disabled', false);
  await chooseRole('Ana Diaz', 'Viewer');
  await waitFor(async () => {
    expect((await db.accessGrants.get(['document', documentId, 'user', ana]))?.role).toBe('viewer');
  });
});

test('the row menu offers Make owner then Revoke access, the latter in the danger tone', async () => {
  await seedPeople();
  await open(3);
  const more = screen.getByRole('button', { name: 'More actions for Ana Diaz' });
  expect(more.title).toBe('More actions for Ana Diaz');
  fireEvent.click(more);
  const items = await screen.findAllByRole('menuitem');
  expect(items.map((item) => item.textContent)).toEqual(['Make owner', 'Revoke access']);
  expect(items[1]?.dataset.tone).toBe('danger');
});

test('Revoke access asks first; Cancel writes nothing', async () => {
  await seedPeople();
  await open(3);
  const confirmation = await askToRevoke('Ana Diaz');
  expect(confirmation.textContent).toContain(
    "They'll lose access right away. Changes they haven't synced yet won't be saved.",
  );
  const confirm = within(confirmation).getByRole('button', { name: 'Revoke access' });
  expect(confirm.dataset.tone).toBe('danger');
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
  expect((await db.outbox.toArray()).some((entry) => entry.op === 'grant.revoke')).toBe(false);
  expect(within(people()).getAllByRole('listitem')).toHaveLength(3);
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'More actions for Ana Diaz' }),
  );
});

test('the revoke confirmation goes when the user stops being the owner', async () => {
  await seedPeople();
  await open(3);
  await askToRevoke('Ana Diaz');
  await db.accessGrants.update(['document', documentId, 'user', userId], { role: 'editor' });
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
  expect((await db.outbox.toArray()).some((entry) => entry.op === 'grant.revoke')).toBe(false);
});

test('revoking writes grant.revoke, drops the row and announces it', async () => {
  await seedPeople();
  await open(3);
  await revoke('Ana Diaz');
  await waitFor(() => {
    expect(within(people()).getAllByRole('listitem')).toHaveLength(3);
  });
  expect(
    (await db.accessGrants.get(['document', documentId, 'user', ana]))?.revokedAt,
  ).not.toBeNull();
  expect((await lastEntry())?.op).toBe('grant.revoke');
  await waitFor(() => {
    expect(status()).toContain('Revoked access for Ana Diaz');
  });
});

test("focus after revoking moves to the next row's role button", async () => {
  await seedPeople();
  await open(3);
  await revoke('Ana Diaz');
  await waitFor(() => {
    expect(document.activeElement).toBe(roleButton('Ben Ito'));
  });
});

test('focus after revoking the last row', async () => {
  await profile(ana, 'Ana Diaz');
  await profile(ben, 'Ben Ito');
  await grant(ana, 'editor');
  await grant(ben, 'viewer');
  await open(3);

  await revoke('Ben Ito');
  await waitFor(() => {
    expect(document.activeElement).toBe(roleButton('Ana Diaz'));
  });

  await revoke('Ana Diaz');
  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Add people' }));
  });
});

test('a failed role change keeps the stored role and says so', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await seedPeople();
  await open(3);
  // Without a signed-in user on the device, every repository write throws.
  await db.syncMeta.delete('userId');

  await chooseRole('Ana Diaz', 'Viewer');
  await waitFor(() => {
    expect(status()).toContain("Couldn't change Ana Diaz's role. Try again.");
  });
  expect(roleButton('Ana Diaz').textContent).toBe('Editor');

  await revoke('Ana Diaz');
  await waitFor(() => {
    expect(status()).toContain("Couldn't revoke access for Ana Diaz. Try again.");
  });
  expect(rowOf('Ana Diaz')).toBeTruthy();
});

test('a non-owner sees the list with roles as text and no Add people', async () => {
  const owner = uuidv7();
  await profile(owner, 'Olu Park');
  await grant(owner, 'owner');
  await db.accessGrants.update(['document', documentId, 'user', userId], { role: 'viewer' });
  await open(2);
  const dialog = await screen.findByRole('dialog', { name: 'People with access to "Notes"' });
  expect(dialog.textContent).toContain('Only the owner can share this document.');
  expect(screen.queryByRole('region', { name: 'Add people' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Role for / })).toBeNull();
  expect(within(rowOf('Olu Park')).getByText('Owner')).toBeTruthy();
  expect(within(rowOf('You')).getByText('Viewer')).toBeTruthy();
});

async function startTransfer() {
  await seedPeople();
  await open(3);
  const more = screen.getByRole('button', { name: 'More actions for Ana Diaz' });
  more.focus();
  fireEvent.click(more);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Make owner' }));
  return screen.findByRole('alertdialog', { name: 'Make Ana Diaz the owner?' });
}

test('Make owner asks first; Cancel writes nothing', async () => {
  const confirmation = await startTransfer();
  expect(confirmation.textContent).toContain(
    "Ana Diaz will be able to share, trash and delete this document. You'll become an editor, and only Ana Diaz can make you the owner again.",
  );
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
  expect((await db.outbox.toArray()).some((entry) => entry.op === 'grant.transferOwnership')).toBe(
    false,
  );
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'More actions for Ana Diaz' }),
  );
});

test('switches to the read-only view after a transfer, focus on the dialog', async () => {
  const confirmation = await startTransfer();
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Make owner' }));

  await waitFor(() => {
    expect(screen.queryByRole('region', { name: 'Add people' })).toBeNull();
  });
  const entry = await lastEntry();
  expect(entry?.op).toBe('grant.transferOwnership');
  expect(entry?.op === 'grant.transferOwnership' && entry.payload.toPrincipalId).toBe(ana);
  expect(screen.queryByRole('button', { name: /^Role for / })).toBeNull();
  await waitFor(() => {
    const first = within(people()).getAllByRole('listitem')[0];
    expect(first?.textContent).toContain('Ana Diaz');
    expect(first?.textContent).toContain('Owner');
  });
  expect(within(rowOf('You')).getByText('Editor')).toBeTruthy();
  await waitFor(() => {
    expect(status()).toContain('Ana Diaz is now the owner');
  });
  expect(document.activeElement).toBe(
    screen.getByRole('dialog', { name: 'People with access to "Notes"' }),
  );
});

test('phone rows put the controls on a second line', async () => {
  installMatchMedia(false, 375);
  await seedPeople();
  await open(3);
  expect(screen.getByRole('dialog', { name: 'Share "Notes"' }).dataset.layout).toBe('phone');
  // jsdom can't lay out; the wrapper is what the phone CSS wraps onto its own line.
  expect(roleButton('Ana Diaz').closest('.share-dialog-person-controls')).not.toBeNull();
  expect(
    screen
      .getByRole('button', { name: 'More actions for Ana Diaz' })
      .closest('.share-dialog-person-controls'),
  ).not.toBeNull();
});

test("a confirmation's close event doesn't close the share dialog", async () => {
  const confirmation = await startTransfer();
  // As Chrome's close watcher does on Escape: the dialog closes natively, firing `close`.
  fireEvent(confirmation, new Event('close'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole('dialog', { name: 'Share "Notes"' })).not.toBeNull();
});

test('the transfer confirmation goes when the user stops being the owner', async () => {
  await startTransfer();
  await db.accessGrants.update(['document', documentId, 'user', userId], { role: 'editor' });
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
  expect((await db.outbox.toArray()).some((entry) => entry.op === 'grant.transferOwnership')).toBe(
    false,
  );
});

const LINK_WARNING =
  'A share link to this document still works, so Ana Diaz could join again. Revoke the link too to prevent that.';

test('revoking a person warns about a share link that still works', async () => {
  await seedPeople();
  await openShareLinks(db, documentId, [shareLinkRow(documentId, { days: null })]);
  await screen.findByRole('list', { name: 'Share links' });
  expect((await askToRevoke('Ana Diaz')).textContent).toContain(LINK_WARNING);
});

test.each(['expired', 'not loaded'])(
  'revoking a person says nothing of a share link when it is %s',
  async (kind) => {
    await seedPeople();
    const { calls } = await openShareLinks(
      db,
      documentId,
      [shareLinkRow(documentId, { days: -1 })],
      kind === 'expired' ? {} : { list_share_links: () => new Promise(() => undefined) },
    );
    await waitFor(() => {
      expect(calls('list_share_links')).toHaveLength(1);
    });
    await within(await screen.findByRole('list', { name: 'People with access' })).findByText(
      'Ana Diaz',
    );
    expect((await askToRevoke('Ana Diaz')).textContent).not.toContain('share link');
  },
);
