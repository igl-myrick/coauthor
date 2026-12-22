import { uuidv7, type InviteRow, type ProfileSearchResult, type Uuid } from '@coauthor/shared';
import { onlineManager } from '@tanstack/react-query';
import { act, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { renderWithContext } from '../test/render-with-context';
import type { CollaboratorEntry } from './collaborators';
import { useInvites, type Invites } from './use-invites';

const userId = uuidv7();
const documentId = uuidv7();

type Options = Parameters<typeof useInvites>[0];

afterEach(() => {
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

const inviteFor = (email: string): InviteRow => ({
  id: uuidv7(),
  resource_type: 'document',
  resource_id: documentId,
  email,
  role: 'editor',
  invited_by: userId,
  created_at: '2026-12-15T12:00:00Z',
  expires_at: '2027-01-14T12:00:00Z',
  accepted_at: null,
  accepted_by: null,
  revoked_at: null,
});

const collaborator = (over: Partial<CollaboratorEntry> = {}): CollaboratorEntry => ({
  principalId: uuidv7(),
  role: 'editor',
  person: null,
  email: null,
  syncState: 'synced',
  ...over,
});
const self = collaborator({ principalId: userId, role: 'owner', email: 'me@example.com' });

type Rpc = (args: Record<string, unknown>) => unknown;

/** The hook over a fake server: `list` is what `list_invites` returns; `rpcs` answers others. */
async function setup({
  list = [],
  rpcs = {},
  options = {},
}: {
  list?: InviteRow[];
  rpcs?: Record<string, Rpc>;
  options?: Partial<Options>;
} = {}) {
  const server = { list };
  const supabase = fakeSupabase();
  supabase.rpc.mockImplementation(((name: string, args: Record<string, unknown>) => {
    try {
      const data =
        rpcs[name] !== undefined ? rpcs[name](args) : name === 'list_invites' ? server.list : null;
      // An answer that is itself a promise leaves the call waiting on it.
      return Promise.resolve(data).then((value: unknown) => ({ data: value, error: null }));
    } catch (error) {
      return Promise.resolve({ data: null, error });
    }
  }) as never);

  const latest: { invites?: Invites; setOptions?: (next: Partial<Options>) => void } = {};
  function Probe() {
    const [over, setOver] = useState<Partial<Options>>(options);
    latest.setOptions = (next) => {
      setOver((current) => ({ ...current, ...next }));
    };
    latest.invites = useInvites({
      userId,
      documentId,
      owner: true,
      documentSynced: true,
      collaborators: [self],
      standIns: new Map<Uuid, ProfileSearchResult>(),
      ...over,
    });
    return null;
  }
  const view = await renderWithContext(() => <Probe />, supabase);
  const calls = (name: string) =>
    (supabase.rpc.mock.calls as unknown as [string, Record<string, unknown>][]).filter(
      ([called]) => called === name,
    );
  return {
    ...view,
    server,
    calls,
    invites: () => {
      if (latest.invites === undefined) throw new Error('not rendered');
      return latest.invites;
    },
    emails: () => latest.invites?.pending.map((invite) => invite.email),
    set: (next: Partial<Options>) => {
      act(() => latest.setOptions?.(next));
    },
  };
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const fail = (message: string) => (): never => {
  throw new Error(message);
};

test('lists pending invites for the owner', async () => {
  const t = await setup({ list: [inviteFor('ana@example.com'), inviteFor('cy@example.com')] });
  await waitFor(() => {
    expect(t.emails()).toEqual(['ana@example.com', 'cy@example.com']);
  });
  expect(t.invites()).toMatchObject({ status: 'ready', canChange: true });
  expect(t.calls('list_invites')).toHaveLength(1);
});

test('does not call list_invites for a non-owner', async () => {
  const t = await setup({ options: { owner: false } });
  await settle();
  expect(t.calls('list_invites')).toHaveLength(0);
  expect(t.invites().status).toBe('none');
});

test('once ownership has moved to someone else, asks for nothing, even while the role here is old', async () => {
  const t = await setup();
  await waitFor(() => {
    expect(t.invites().status).toBe('ready');
  });
  // A transfer reaches the collaborators and the user's role in separate reads.
  t.set({ collaborators: [{ ...self, role: 'editor' }], documentSynced: false });
  expect(t.invites()).toMatchObject({ status: 'none', canChange: false });
  t.set({ documentSynced: true });
  await settle();
  expect(t.calls('list_invites')).toHaveLength(1);
});

test('does not call list_invites offline', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const t = await setup();
  await settle();
  expect(t.calls('list_invites')).toHaveLength(0);
  expect(t.invites()).toMatchObject({ status: 'none', canChange: false });
});

test('does not call list_invites again once there is no session', async () => {
  const t = await setup();
  await waitFor(() => {
    expect(t.calls('list_invites')).toHaveLength(1);
  });
  act(() => {
    t.sessionStatus.setState({ hasSession: false });
  });
  t.set({ collaborators: [self, collaborator()] });
  await settle();
  expect(t.calls('list_invites')).toHaveLength(1);
  expect(t.invites().canChange).toBe(false);
});

test('keeps a loaded list offline, which can no longer change', async () => {
  const t = await setup({ list: [inviteFor('ana@example.com')] });
  await waitFor(() => {
    expect(t.emails()).toHaveLength(1);
  });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
  expect(t.invites()).toMatchObject({ status: 'ready', canChange: false });
  expect(t.emails()).toEqual(['ana@example.com']);
});

test('an error with nothing loaded is status error, and retry loads again', async () => {
  let broken = true;
  const t = await setup({
    rpcs: {
      list_invites: () => {
        if (broken) throw new Error('boom');
        return [inviteFor('ana@example.com')];
      },
    },
  });
  await waitFor(() => {
    expect(t.invites().status).toBe('error');
  });
  broken = false;
  act(() => {
    t.invites().retry();
  });
  await waitFor(() => {
    expect(t.emails()).toEqual(['ana@example.com']);
  });
  expect(t.invites().status).toBe('ready');
});

test('a failed reload keeps the loaded list', async () => {
  let broken = false;
  const t = await setup({
    rpcs: {
      list_invites: () => {
        if (broken) throw new Error('boom');
        return [inviteFor('ana@example.com')];
      },
    },
  });
  await waitFor(() => {
    expect(t.emails()).toHaveLength(1);
  });
  broken = true;
  t.set({ collaborators: [self, collaborator()] });
  await waitFor(() => {
    expect(t.calls('list_invites')).toHaveLength(2);
  });
  await settle();
  expect(t.invites().status).toBe('ready');
  expect(t.emails()).toEqual(['ana@example.com']);
});

test('hides an invite whose address has access', async () => {
  const added = uuidv7();
  const t = await setup({
    list: ['ana', 'ben', 'cy'].map((name) => inviteFor(`${name}@example.com`)),
    options: {
      collaborators: [
        self,
        collaborator({ email: 'Ana@Example.com' }),
        // No profile on the device yet: known by the search result they were added from.
        collaborator({ principalId: added }),
      ],
      standIns: new Map([
        [added, { id: added, displayName: 'Ben', email: 'ben@example.com', avatarUrl: null }],
      ]),
    },
  });
  await waitFor(() => {
    expect(t.emails()).toEqual(['cy@example.com']);
  });
});

test('inviting returns invited and reloads the list', async () => {
  const t = await setup({
    rpcs: { create_invite: () => ({ kind: 'invite', invite_id: uuidv7() }) },
  });
  await waitFor(() => {
    expect(t.invites().status).toBe('ready');
  });
  t.server.list = [inviteFor('ana@example.com')];
  let result: string | undefined;
  await act(async () => {
    result = await t.invites().invite('ana@example.com', 'viewer');
  });
  expect(result).toBe('invited');
  await waitFor(() => {
    expect(t.emails()).toEqual(['ana@example.com']);
  });
  expect(t.syncNow).not.toHaveBeenCalled();
});

test('an invite made while the list first loads still shows', async () => {
  let finishFirst: (rows: InviteRow[]) => void = () => undefined;
  let loads = 0;
  const t = await setup({
    rpcs: {
      list_invites: () =>
        ++loads === 1
          ? new Promise((resolve) => {
              finishFirst = resolve;
            })
          : [inviteFor('ana@example.com')],
      create_invite: () => ({ kind: 'invite', invite_id: uuidv7() }),
    },
  });
  await waitFor(() => {
    expect(loads).toBe(1);
  });
  await act(() => t.invites().invite('ana@example.com', 'viewer'));
  // The first load answers late, with the list as it was before the invite.
  act(() => {
    finishFirst([]);
  });
  await settle();
  expect(t.emails()).toEqual(['ana@example.com']);
});

test('a revoke during a reload stays revoked', async () => {
  const [ana, cy] = [inviteFor('ana@example.com'), inviteFor('cy@example.com')];
  let loads = 0;
  const t = await setup({
    rpcs: { list_invites: () => (++loads === 1 ? [ana, cy] : new Promise(() => undefined)) },
  });
  await waitFor(() => {
    expect(t.emails()).toHaveLength(2);
  });
  // A collaborator appears: the list reloads, and that load is still running.
  t.set({ collaborators: [self, collaborator()] });
  await waitFor(() => {
    expect(loads).toBe(2);
  });
  const first = t.invites().pending[0];
  if (first === undefined) throw new Error('no invite');
  await act(() => t.invites().revoke(first));
  await settle();
  expect(t.emails()).toEqual(['cy@example.com']);
});

test('inviting someone with an account returns added, closes their old invite and syncs', async () => {
  const old = inviteFor('ana@example.com');
  const t = await setup({
    list: [old],
    rpcs: { create_invite: () => ({ kind: 'grant', grant_id: uuidv7() }) },
  });
  await waitFor(() => {
    expect(t.emails()).toHaveLength(1);
  });
  t.server.list = [];
  let result: string | undefined;
  await act(async () => {
    result = await t.invites().invite('Ana@example.com', 'viewer');
  });
  expect(result).toBe('added');
  expect(t.calls('revoke_invite')).toEqual([['revoke_invite', { p_invite_id: old.id }]]);
  expect(t.syncNow).toHaveBeenCalledTimes(1);
  await waitFor(() => {
    expect(t.emails()).toEqual([]);
  });
});

test('added does not wait for the old invite to close', async () => {
  const t = await setup({
    list: [inviteFor('ana@example.com')],
    rpcs: {
      create_invite: () => ({ kind: 'grant', grant_id: uuidv7() }),
      revoke_invite: () => new Promise(() => undefined),
    },
  });
  await waitFor(() => {
    expect(t.emails()).toHaveLength(1);
  });
  await act(async () => {
    const stuck = new Promise((resolve) => setTimeout(resolve, 200, 'stuck'));
    expect(await Promise.race([t.invites().invite('ana@example.com', 'viewer'), stuck])).toBe(
      'added',
    );
  });
});

test('a failed close still returns added', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const t = await setup({
    list: [inviteFor('ana@example.com')],
    rpcs: {
      create_invite: () => ({ kind: 'grant', grant_id: uuidv7() }),
      revoke_invite: fail('boom'),
    },
  });
  await waitFor(() => {
    expect(t.emails()).toHaveLength(1);
  });
  await act(async () => {
    await expect(t.invites().invite('ana@example.com', 'viewer')).resolves.toBe('added');
  });
  expect(warn).toHaveBeenCalled();
  expect(t.syncNow).toHaveBeenCalledTimes(1);
});

test("a failed invite rejects with the server's error", async () => {
  const t = await setup({ rpcs: { create_invite: fail('not_found') } });
  await expect(t.invites().invite('ana@example.com', 'viewer')).rejects.toThrow('not_found');
});

test('revoking drops the invite at once, before the list reloads', async () => {
  const [ana, cy] = [inviteFor('ana@example.com'), inviteFor('cy@example.com')];
  let loads = 0;
  const t = await setup({
    rpcs: {
      // Only the first load answers.
      list_invites: () => (++loads === 1 ? [ana, cy] : new Promise(() => undefined)),
    },
  });
  await waitFor(() => {
    expect(t.emails()).toHaveLength(2);
  });
  const first = t.invites().pending[0];
  if (first === undefined) throw new Error('no invite');
  await act(() => t.invites().revoke(first));
  expect(t.calls('revoke_invite')).toEqual([['revoke_invite', { p_invite_id: ana.id }]]);
  await waitFor(() => {
    expect(t.emails()).toEqual(['cy@example.com']);
  });
  expect(loads).toBe(2);
});

test('a failed revoke rejects and keeps the invite', async () => {
  const t = await setup({
    list: [inviteFor('ana@example.com')],
    rpcs: { revoke_invite: fail('boom') },
  });
  await waitFor(() => {
    expect(t.emails()).toHaveLength(1);
  });
  const first = t.invites().pending[0];
  if (first === undefined) throw new Error('no invite');
  await act(async () => {
    await expect(t.invites().revoke(first)).rejects.toThrow('boom');
  });
  await settle();
  expect(t.emails()).toEqual(['ana@example.com']);
});

test('closing the invite for an address without one calls nothing', async () => {
  const t = await setup({ list: [inviteFor('ana@example.com')] });
  await waitFor(() => {
    expect(t.emails()).toHaveLength(1);
  });
  await act(() => t.invites().closeFor('ben@example.com'));
  expect(t.calls('revoke_invite')).toHaveLength(0);
});

test('reloads when a collaborator appears, but not when the collaborators first load', async () => {
  const t = await setup({ options: { collaborators: [] } });
  await waitFor(() => {
    expect(t.invites().status).toBe('ready');
  });
  t.set({ collaborators: [self] });
  await settle();
  expect(t.calls('list_invites')).toHaveLength(1);
  t.set({ collaborators: [self, collaborator()] });
  await waitFor(() => {
    expect(t.calls('list_invites')).toHaveLength(2);
  });
});

test('reloads when the document has synced, but not when its row first loads', async () => {
  const t = await setup({ options: { documentSynced: undefined } });
  await waitFor(() => {
    expect(t.invites().status).toBe('ready');
  });
  t.set({ documentSynced: true });
  await settle();
  expect(t.calls('list_invites')).toHaveLength(1);
  t.set({ documentSynced: false });
  t.set({ documentSynced: true });
  await waitFor(() => {
    expect(t.calls('list_invites')).toHaveLength(2);
  });
});
