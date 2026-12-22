import { uuidv7, type ShareLinkRow } from '@coauthor/shared';
import { onlineManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { act, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { renderWithContext } from '../test/render-with-context';
import type { CollaboratorEntry } from './collaborators';
import { useShareLinks, type ShareLinksState } from './use-share-links';

const userId = uuidv7();
const documentId = uuidv7();

type Options = Parameters<typeof useShareLinks>[0];

afterEach(() => {
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

const linkFor = (role: ShareLinkRow['role'] = 'viewer'): ShareLinkRow => ({
  id: uuidv7(),
  resource_type: 'document',
  resource_id: documentId,
  role,
  created_by: userId,
  created_at: '2026-12-15T12:00:00Z',
  expires_at: '2027-01-14T12:00:00Z',
  revoked_at: null,
});

const self: CollaboratorEntry = {
  principalId: userId,
  role: 'owner',
  person: null,
  email: 'me@example.com',
  syncState: 'synced',
};

type Rpc = (args: Record<string, unknown>) => unknown;

/** The hook over a fake server: `list` is what `list_share_links` returns; `rpcs` answers others. */
async function setup({
  list = [],
  rpcs = {},
  options = {},
}: {
  list?: ShareLinkRow[];
  rpcs?: Record<string, Rpc>;
  options?: Partial<Options>;
} = {}) {
  const server = { list };
  const supabase = fakeSupabase();
  supabase.rpc.mockImplementation(((name: string, args: Record<string, unknown>) => {
    try {
      const data =
        rpcs[name] !== undefined
          ? rpcs[name](args)
          : name === 'list_share_links'
            ? server.list
            : null;
      // An answer that is itself a promise leaves the call waiting on it.
      return Promise.resolve(data).then((value: unknown) => ({ data: value, error: null }));
    } catch (error) {
      return Promise.resolve({ data: null, error });
    }
  }) as never);

  const latest: {
    links?: ShareLinksState;
    client?: QueryClient;
    setOptions?: (next: Partial<Options>) => void;
  } = {};
  function Probe() {
    const [over, setOver] = useState<Partial<Options>>(options);
    latest.client = useQueryClient();
    latest.setOptions = (next) => {
      setOver((current) => ({ ...current, ...next }));
    };
    latest.links = useShareLinks({
      userId,
      documentId,
      owner: true,
      documentSynced: true,
      collaborators: [self],
      ...over,
    });
    return null;
  }
  const view = await renderWithContext(() => <Probe />, supabase);
  return {
    ...view,
    server,
    calls: (name: string) =>
      (supabase.rpc.mock.calls as unknown as [string, Record<string, unknown>][]).filter(
        ([called]) => called === name,
      ),
    client: () => latest.client!,
    links: () => {
      if (latest.links === undefined) throw new Error('not rendered');
      return latest.links;
    },
    ids: () => latest.links?.links.map((link) => link.id),
    set: (next: Partial<Options>) => {
      act(() => latest.setOptions?.(next));
    },
  };
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const fail = (message: string) => (): never => {
  throw new Error(message);
};

test('lists links for the owner', async () => {
  const list = [linkFor('viewer'), linkFor('editor')];
  const t = await setup({ list });
  await waitFor(() => {
    expect(t.ids()).toEqual(list.map((link) => link.id));
  });
  expect(t.links()).toMatchObject({ status: 'ready', canChange: true });
  expect(t.calls('list_share_links')).toHaveLength(1);
});

test('does not call list_share_links for a non-owner', async () => {
  const t = await setup({ options: { owner: false } });
  await settle();
  expect(t.calls('list_share_links')).toHaveLength(0);
  expect(t.links()).toMatchObject({ status: 'none', canChange: false });
});

test('once ownership has moved to someone else, asks for nothing, even while the role here is old', async () => {
  const t = await setup();
  await waitFor(() => {
    expect(t.links().status).toBe('ready');
  });
  // A transfer reaches the collaborators and the user's role in separate reads.
  t.set({ collaborators: [{ ...self, role: 'editor' }], documentSynced: false });
  expect(t.links()).toMatchObject({ status: 'none', canChange: false });
  t.set({ documentSynced: true });
  await settle();
  expect(t.calls('list_share_links')).toHaveLength(1);
});

test('does not call list_share_links offline', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const t = await setup();
  await settle();
  expect(t.calls('list_share_links')).toHaveLength(0);
  expect(t.links()).toMatchObject({ status: 'none', canChange: false });
});

test('does not call list_share_links again once there is no session', async () => {
  const t = await setup({ options: { documentSynced: false } });
  await waitFor(() => {
    expect(t.links().status).toBe('ready');
  });
  act(() => {
    t.sessionStatus.setState({ hasSession: false });
  });
  t.set({ documentSynced: true });
  await settle();
  expect(t.calls('list_share_links')).toHaveLength(1);
  expect(t.links().canChange).toBe(false);
});

test('keeps a loaded list offline, which can no longer change', async () => {
  const t = await setup({ list: [linkFor()] });
  await waitFor(() => {
    expect(t.ids()).toHaveLength(1);
  });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
  expect(t.links()).toMatchObject({ status: 'ready', canChange: false });
  expect(t.ids()).toHaveLength(1);
});

test('an error with nothing loaded is status error, and retry loads again', async () => {
  let broken = true;
  const t = await setup({
    rpcs: {
      list_share_links: () => {
        if (broken) throw new Error('boom');
        return [linkFor()];
      },
    },
  });
  await waitFor(() => {
    expect(t.links().status).toBe('error');
  });
  broken = false;
  act(() => {
    t.links().retry();
  });
  await waitFor(() => {
    expect(t.links().status).toBe('ready');
  });
  expect(t.ids()).toHaveLength(1);
});

test('creating returns the token, reloads the list and keeps the token out of the cache', async () => {
  const t = await setup({ rpcs: { create_share_link: () => 'secret-token' } });
  await waitFor(() => {
    expect(t.links().status).toBe('ready');
  });
  const created = linkFor('commenter');
  t.server.list = [created];
  let token: string | undefined;
  await act(async () => {
    token = await t.links().create('commenter', null);
  });
  expect(token).toBe('secret-token');
  expect(t.calls('create_share_link')).toEqual([
    ['create_share_link', { p_resource_id: documentId, p_role: 'commenter' }],
  ]);
  await waitFor(() => {
    expect(t.ids()).toEqual([created.id]);
  });
  const cached = [
    ...t.client().getQueryCache().getAll(),
    ...t.client().getMutationCache().getAll(),
  ].map((entry) => JSON.stringify(entry.state));
  expect(cached.length).toBeGreaterThan(0);
  expect(cached.join()).not.toContain('secret-token');
});

test('a failed create rejects and reloads the list too, in case only the answer was lost', async () => {
  const t = await setup({ rpcs: { create_share_link: fail('Failed to fetch') } });
  await waitFor(() => {
    expect(t.links().status).toBe('ready');
  });
  const made = linkFor();
  t.server.list = [made];
  await act(async () => {
    await expect(t.links().create('viewer', 30)).rejects.toThrow('Failed to fetch');
  });
  await waitFor(() => {
    expect(t.ids()).toEqual([made.id]);
  });
});

test("create and revoke don't wait for the list", async () => {
  const link = linkFor();
  let loads = 0;
  const t = await setup({
    rpcs: {
      list_share_links: () => (++loads === 1 ? [link] : new Promise(() => undefined)),
      create_share_link: () => 'secret-token',
    },
  });
  await waitFor(() => {
    expect(t.ids()).toHaveLength(1);
  });
  await act(async () => {
    const stuck = new Promise((resolve) => setTimeout(resolve, 200, 'stuck'));
    const both = (async () => {
      await t.links().create('viewer', 1);
      await t.links().revoke(t.links().links[0]!);
      return 'done';
    })();
    expect(await Promise.race([both, stuck])).toBe('done');
  });
});

test('revoking drops the link at once and asks for a sync', async () => {
  const [first, second] = [linkFor(), linkFor('editor')];
  let loads = 0;
  const t = await setup({
    // Only the first load answers.
    rpcs: {
      list_share_links: () => (++loads === 1 ? [first, second] : new Promise(() => undefined)),
    },
  });
  await waitFor(() => {
    expect(t.ids()).toHaveLength(2);
  });
  await act(() => t.links().revoke(t.links().links[0]!));
  expect(t.calls('revoke_share_link')).toEqual([['revoke_share_link', { p_link_id: first.id }]]);
  await waitFor(() => {
    expect(t.ids()).toEqual([second.id]);
  });
  expect(t.syncNow).toHaveBeenCalledTimes(1);
});

test("a failed revoke rejects, keeps the link and doesn't sync", async () => {
  const t = await setup({ list: [linkFor()], rpcs: { revoke_share_link: fail('boom') } });
  await waitFor(() => {
    expect(t.ids()).toHaveLength(1);
  });
  await act(async () => {
    await expect(t.links().revoke(t.links().links[0]!)).rejects.toThrow('boom');
  });
  await settle();
  expect(t.ids()).toHaveLength(1);
  expect(t.syncNow).not.toHaveBeenCalled();
});

test('reloads once the document has synced, but not when its row first loads', async () => {
  const t = await setup({ options: { documentSynced: undefined } });
  await waitFor(() => {
    expect(t.links().status).toBe('ready');
  });
  t.set({ documentSynced: true });
  await settle();
  expect(t.calls('list_share_links')).toHaveLength(1);
  t.set({ documentSynced: false });
  t.set({ documentSynced: true });
  await waitFor(() => {
    expect(t.calls('list_share_links')).toHaveLength(2);
  });
});
