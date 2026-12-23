import 'fake-indexeddb/auto';
import { uuidv7, type InviteRow, type Uuid } from '@coauthor/shared';
import { bindUser, createDocument, type LocalDatabase } from '@coauthor/sync';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { installMatchMedia } from '../test/match-media';
import { renderApp, testDatabase } from '../test/render-app';
import { inviteMessage } from './invite-message';

let db: LocalDatabase;
let userId: Uuid;
let documentId: Uuid;

beforeEach(async () => {
  db = testDatabase();
  userId = uuidv7();
  await bindUser(db, userId);
  documentId = await createDocument(db, { title: 'Notes' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
  onlineManager.setOnline(true);
  await db.delete();
});

const DAY = 24 * 60 * 60 * 1000;
const inviteFor = (email: string, days = 30, role: InviteRow['role'] = 'editor'): InviteRow => ({
  id: uuidv7(),
  resource_type: 'document',
  resource_id: documentId,
  email,
  role,
  invited_by: userId,
  created_at: new Date(Date.now() - DAY).toISOString(),
  expires_at: new Date(Date.now() + days * DAY).toISOString(),
  accepted_at: null,
  accepted_by: null,
  revoked_at: null,
});

type Answer = (args: Record<string, unknown>) => unknown;

/**
 * The app with the share dialog open over a fake server that holds `list`: revoking takes an
 * invite out of it. `rpcs` answers by name instead.
 */
async function open(list: InviteRow[], rpcs: Record<string, Answer> = {}) {
  const server = { list };
  const answers: Record<string, Answer> = {
    search_profiles: () => [],
    list_invites: () => server.list,
    create_invite: () => ({ kind: 'invite', invite_id: uuidv7() }),
    revoke_invite: ({ p_invite_id }) => {
      server.list = server.list.filter((invite) => invite.id !== p_invite_id);
      return null;
    },
    ...rpcs,
  };
  const supabase = fakeSupabase();
  supabase.rpc.mockImplementation(((name: string, args: Record<string, unknown>) => {
    try {
      return Promise.resolve(answers[name]?.(args) ?? null).then((data) => ({ data, error: null }));
    } catch (error) {
      return Promise.resolve({ data: null, error });
    }
  }) as never);
  const app = renderApp(db, '/', supabase);
  act(() => {
    app.uiStore.getState().openShare(documentId);
  });
  await screen.findByRole('dialog');
  const calls = (name: string) =>
    (supabase.rpc.mock.calls as unknown as [string, Record<string, unknown>][])
      .filter(([called]) => called === name)
      .map(([, args]) => args);
  return { ...app, server, calls };
}

const section = () => screen.findByRole('list', { name: 'Pending invites' });
const rowFor = async (email: string) =>
  within(await section())
    .getByText(email)
    .closest('li')!;
const button = async (email: string, name: string) =>
  within(await rowFor(email)).getByRole<HTMLButtonElement>('button', { name });
const status = () => within(screen.getByRole('dialog')).getByRole('status').textContent;
const announced = (text: string) =>
  waitFor(() => {
    expect(status()).toBe(text);
  });
async function openMore(email: string) {
  const more = await button(email, `More actions for ${email}`);
  expect(more.title).toBe(`More actions for ${email}`);
  more.focus();
  fireEvent.click(more);
  return screen.findByRole('menuitem', { name: 'Revoke invite' });
}
function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

test('lists invites with their role and expiry, under the note about email', async () => {
  const live = inviteFor('ana@example.com');
  await open([live, inviteFor('cy@example.com', -1, 'viewer')]);
  const rows = within(await section()).getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  const expires = new Date(live.expires_at);
  const day = String(expires.getDate());
  expect(rows[0]?.textContent).toContain('ana@example.com');
  expect(rows[0]?.textContent).toMatch(new RegExp(`Editor · Expires .*${day}`));
  expect(rows[1]?.textContent).toContain('cy@example.com');
  expect(rows[1]?.textContent).toContain('Viewer · Expired');
  expect(
    screen.getByText("coauthor doesn't send emails. Copy the message and send it yourself."),
  ).toBeTruthy();
  expect(await button('ana@example.com', 'Copy message')).toBeTruthy();
  expect(await button('cy@example.com', 'Invite again')).toBeTruthy();
});

test('is absent with no invites', async () => {
  const { calls } = await open([]);
  await waitFor(() => {
    expect(calls('list_invites')).toHaveLength(1);
  });
  expect(screen.queryByRole('heading', { name: 'Pending invites' })).toBeNull();
});

test('goes when the owner transfers the document, without asking for the list again', async () => {
  const { calls } = await open([inviteFor('ana@example.com')]);
  await section();
  const [own] = await db.accessGrants.toArray();
  if (own === undefined) throw new Error('no owner grant');
  await act(async () => {
    await db.accessGrants.bulkPut([
      { ...own, role: 'editor' },
      { ...own, id: uuidv7(), principalId: uuidv7(), role: 'owner' },
    ]);
  });
  await screen.findByRole('dialog', { name: 'People with access to "Notes"' });
  expect(screen.queryByRole('heading', { name: 'Pending invites' })).toBeNull();
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(calls('list_invites')).toHaveLength(1);
});

test('Copy message copies the message and says Copied for a moment', async () => {
  const invite = inviteFor('ana@example.com');
  const writeText = vi.fn(() => Promise.resolve());
  stubClipboard(writeText);
  await open([invite]);
  const copy = await button('ana@example.com', 'Copy message');
  fireEvent.click(copy);
  await waitFor(() => {
    expect(copy.textContent).toBe('Copied');
  });
  expect(writeText).toHaveBeenCalledWith(
    inviteMessage({
      title: 'Notes',
      email: 'ana@example.com',
      expiresAt: invite.expires_at,
      origin: window.location.origin,
    }),
  );
  await announced('Copied the message for ana@example.com');
  await waitFor(
    () => {
      expect(copy.textContent).toBe('Copy message');
    },
    { timeout: 3000 },
  );
});

test.each(['refused', 'missing'])('a %s clipboard shows the message to copy', async (kind) => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  if (kind === 'refused') stubClipboard(() => Promise.reject(new Error('denied')));
  await open([inviteFor('ana@example.com')]);
  fireEvent.click(await button('ana@example.com', 'Copy message'));
  expect(await screen.findByText("Couldn't copy. Copy it from here.")).toBeTruthy();
  const message = within(await rowFor('ana@example.com')).getByRole<HTMLTextAreaElement>('textbox');
  expect(message.readOnly).toBe(true);
  expect(message.value).toContain('I\'ve shared "Notes" with you on coauthor.');
  expect(document.activeElement).toBe(message);
  expect([message.selectionStart, message.selectionEnd]).toEqual([0, message.value.length]);
});

test('Invite again renews an expired invite', async () => {
  const { server, calls } = await open([inviteFor('cy@example.com', -1, 'viewer')], {
    create_invite: () => {
      server.list = [inviteFor('cy@example.com', 30, 'viewer')];
      return { kind: 'invite', invite_id: uuidv7() };
    },
  });
  fireEvent.click(await button('cy@example.com', 'Invite again'));
  await announced('Invited cy@example.com as viewer');
  expect(calls('create_invite')).toEqual([
    { p_resource_id: documentId, p_email: 'cy@example.com', p_role: 'viewer' },
  ]);
  await waitFor(async () => {
    expect(await button('cy@example.com', 'Copy message')).toBeTruthy();
  });
});

test('Invite again for someone who has signed up since says Added', async () => {
  const { syncNow } = await open([inviteFor('cy@example.com', -1, 'viewer')], {
    create_invite: () => ({ kind: 'grant', grant_id: uuidv7() }),
  });
  const again = await button('cy@example.com', 'Invite again');
  again.focus();
  fireEvent.click(again);
  await announced('Added cy@example.com as viewer');
  expect(syncNow).toHaveBeenCalledTimes(1);
  await waitFor(() => {
    expect(screen.queryByRole('heading', { name: 'Pending invites' })).toBeNull();
  });
  expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Add people' }));
});

test('a failed Invite again says why in the row', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await open([inviteFor('cy@example.com', -1)], {
    create_invite: () => {
      throw new Error('ambiguous_email');
    },
  });
  fireEvent.click(await button('cy@example.com', 'Invite again'));
  const alert = await within(await rowFor('cy@example.com')).findByRole('alert');
  expect(alert.textContent).toBe(
    'More than one account uses that address. Search again and choose one.',
  );
});

test('revoking acts at once, announces, and moves focus', async () => {
  const { calls } = await open(
    ['ana', 'ben', 'cy'].map((name) => inviteFor(`${name}@example.com`)),
  );
  const revoke = async (email: string) => {
    const item = await openMore(email);
    expect(item.dataset.tone).toBe('danger');
    fireEvent.click(item);
    await announced(`Revoked the invite for ${email}`);
  };
  const focusOn = (element: () => Promise<HTMLElement>) =>
    waitFor(async () => {
      expect(document.activeElement).toBe(await element());
    });

  await revoke('ana@example.com');
  await focusOn(() => button('ben@example.com', 'Copy message'));
  await revoke('cy@example.com');
  await focusOn(() => button('ben@example.com', 'Copy message'));
  await revoke('ben@example.com');
  await focusOn(() => screen.findByRole('searchbox', { name: 'Add people' }));
  expect(calls('revoke_invite')).toHaveLength(3);
  expect(screen.queryByRole('heading', { name: 'Pending invites' })).toBeNull();
});

test('a failed revoke keeps the row and says so', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await open([inviteFor('ana@example.com')], {
    revoke_invite: () => {
      throw new Error('boom');
    },
  });
  fireEvent.click(await openMore('ana@example.com'));
  const alert = await within(await rowFor('ana@example.com')).findByRole('alert');
  expect(alert.textContent).toBe("Couldn't revoke the invite for ana@example.com. Try again.");
});

test('offline keeps the list: copying works, inviting again and revoking do not', async () => {
  stubClipboard(() => Promise.resolve());
  await open([inviteFor('ana@example.com'), inviteFor('cy@example.com', -1)]);
  await section();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
  expect((await button('cy@example.com', 'Invite again')).disabled).toBe(true);
  expect((await openMore('ana@example.com')).getAttribute('aria-disabled')).toBe('true');
  const copy = await button('ana@example.com', 'Copy message');
  expect(copy.disabled).toBe(false);
  fireEvent.click(copy);
  await waitFor(() => {
    expect(copy.textContent).toBe('Copied');
  });
});

test('a failed load offers Try again', async () => {
  let broken = true;
  await open([], {
    list_invites: () => {
      if (broken) throw new Error('boom');
      return [inviteFor('ana@example.com')];
    },
  });
  expect(await screen.findByText("Couldn't load pending invites.")).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Pending invites' })).toBeTruthy();
  broken = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await rowFor('ana@example.com')).toBeTruthy();
});

test('Try again keeps focus while loading, then moves it to the list', async () => {
  let finish: (rows: InviteRow[]) => void = () => undefined;
  let loads = 0;
  await open([], {
    list_invites: () => {
      if (++loads === 1) throw new Error('boom');
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  const retry = await screen.findByRole('button', { name: 'Try again' });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => {
    expect(loads).toBe(2);
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(document.activeElement).toBe(retry);
  expect(retry.isConnected).toBe(true);
  act(() => {
    finish([inviteFor('ana@example.com')]);
  });
  await waitFor(async () => {
    expect(document.activeElement).toBe(await button('ana@example.com', 'Copy message'));
  });
});

test('phone rows put the buttons on a second line', async () => {
  installMatchMedia(false, 375);
  await open([inviteFor('ana@example.com')]);
  await section();
  expect(screen.getByRole('dialog').dataset.layout).toBe('phone');
  for (const name of ['Copy message', 'More actions for ana@example.com']) {
    expect(
      (await button('ana@example.com', name)).closest('.share-dialog-person-controls'),
    ).not.toBeNull();
  }
});
