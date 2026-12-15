import { uuidv7, type ShareLinkRow, type Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { act, screen, within } from '@testing-library/react';
import { fakeSupabase } from './fake-supabase';
import { renderApp } from './render-app';

const DAY = 24 * 60 * 60 * 1000;

/** A share link row; `days` from now until it expires, or `null` for one that never does. */
export function shareLinkRow(
  documentId: Uuid,
  over: Partial<ShareLinkRow> & { days?: number | null } = {},
): ShareLinkRow {
  const { days = 30, ...rest } = over;
  return {
    id: uuidv7(),
    resource_type: 'document',
    resource_id: documentId,
    role: 'viewer',
    created_by: uuidv7(),
    created_at: new Date(Date.now() - 40 * DAY).toISOString(),
    expires_at: days === null ? null : new Date(Date.now() + days * DAY).toISOString(),
    revoked_at: null,
    ...rest,
  };
}

type Answer = (args: Record<string, unknown>) => unknown;

/**
 * The app with the share dialog open over a fake server holding `list`: creating a link adds
 * one and answers `new-token`; revoking takes one out. `rpcs` answers by name instead; an
 * answer that throws is the RPC's error.
 */
export async function openShareLinks(
  db: LocalDatabase,
  documentId: Uuid,
  list: ShareLinkRow[],
  rpcs: Record<string, Answer> = {},
) {
  const server = { list };
  const answers: Record<string, Answer> = {
    search_profiles: () => [],
    list_invites: () => [],
    list_share_links: () => server.list,
    create_share_link: ({ p_role, p_expires_at }) => {
      server.list = [
        ...server.list,
        {
          ...shareLinkRow(documentId, { role: p_role as ShareLinkRow['role'] }),
          expires_at: (p_expires_at as string | undefined) ?? null,
        },
      ];
      return 'new-token';
    },
    revoke_share_link: ({ p_link_id }) => {
      server.list = server.list.filter((link) => link.id !== p_link_id);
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
  return {
    ...app,
    server,
    calls: (name: string) =>
      (supabase.rpc.mock.calls as unknown as [string, Record<string, unknown>][])
        .filter(([called]) => called === name)
        .map(([, args]) => args),
  };
}

/** What the share dialog's live region last said. */
export const announcement = () => {
  const regions = within(screen.getByRole('dialog', { name: /Notes/ })).getAllByRole('status');
  return regions.map((region) => region.textContent).join('|');
};
