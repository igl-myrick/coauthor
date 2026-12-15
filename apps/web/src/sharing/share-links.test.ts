import { uuidv7, type ShareLink, type ShareLinkRow } from '@coauthor/shared';
import { expect, test } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import {
  createLinkFailure,
  createShareLink,
  isLinkExpired,
  LINK_EXPIRIES,
  listShareLinks,
  revokeShareLink,
  shareLinkUrl,
} from './share-links';

const documentId = uuidv7();
const NOW = new Date('2026-12-15T12:00:00.000Z');

const row: ShareLinkRow = {
  id: uuidv7(),
  resource_type: 'document',
  resource_id: documentId,
  role: 'viewer',
  created_by: uuidv7(),
  created_at: '2026-12-15T12:00:00Z',
  expires_at: null,
  revoked_at: null,
};

function answering(data: unknown, error: unknown = null) {
  const supabase = fakeSupabase();
  supabase.rpc.mockResolvedValue({ data, error } as never);
  return supabase;
}

test('the expiries, shortest first', () => {
  expect(LINK_EXPIRIES).toEqual([
    { value: 1, label: 'In 1 day' },
    { value: 7, label: 'In 7 days' },
    { value: 30, label: 'In 30 days' },
    { value: null, label: 'Never' },
  ]);
});

test('createShareLink sends the moment the link expires, and answers with the token', async () => {
  const supabase = answering('the-token');
  await expect(createShareLink(supabase.client, documentId, 'editor', 7, NOW)).resolves.toBe(
    'the-token',
  );
  expect(supabase.rpc).toHaveBeenCalledWith('create_share_link', {
    p_resource_id: documentId,
    p_role: 'editor',
    p_expires_at: '2026-12-22T12:00:00.000Z',
  });
});

test('createShareLink sends no expiry for a link that never expires', async () => {
  const supabase = answering('the-token');
  await createShareLink(supabase.client, documentId, 'viewer', null, NOW);
  expect(supabase.rpc).toHaveBeenCalledWith('create_share_link', {
    p_resource_id: documentId,
    p_role: 'viewer',
  });
});

test('createShareLink rejects with the RPC error', async () => {
  const error = new Error('invalid');
  await expect(
    createShareLink(answering(null, error).client, documentId, 'viewer', 1, NOW),
  ).rejects.toBe(error);
});

test('listShareLinks answers camelCase links', async () => {
  const supabase = answering([row]);
  const links = await listShareLinks(supabase.client, documentId);
  expect(supabase.rpc).toHaveBeenCalledWith('list_share_links', { p_resource_id: documentId });
  expect(links).toEqual([
    {
      id: row.id,
      resourceType: 'document',
      resourceId: documentId,
      role: 'viewer',
      createdBy: row.created_by,
      createdAt: row.created_at,
      expiresAt: null,
      revokedAt: null,
    },
  ]);
});

test('a document the server does not have yet has no links; other errors reject', async () => {
  await expect(
    listShareLinks(answering(null, new Error('not_found')).client, documentId),
  ).resolves.toEqual([]);
  await expect(
    listShareLinks(answering(null, new Error('forbidden')).client, documentId),
  ).rejects.toThrow('forbidden');
});

test('revokeShareLink revokes by ID, and rejects with the RPC error', async () => {
  const supabase = answering(null);
  await revokeShareLink(supabase.client, row.id);
  expect(supabase.rpc).toHaveBeenCalledWith('revoke_share_link', { p_link_id: row.id });
  await expect(revokeShareLink(answering(null, new Error('x')).client, row.id)).rejects.toThrow(
    'x',
  );
});

test('a link expires at its moment, and never without one', () => {
  const link = (expiresAt: string | null) => ({ expiresAt }) as ShareLink;
  expect(isLinkExpired(link('2026-12-15T12:00:00Z'), NOW)).toBe(true);
  expect(isLinkExpired(link('2026-12-15T12:00:01Z'), NOW)).toBe(false);
  expect(isLinkExpired(link(null), NOW)).toBe(false);
});

test('the token sits after the hash, which browsers keep to themselves', () => {
  expect(shareLinkUrl('https://coauthor.example', 'abc')).toBe(
    'https://coauthor.example/share#abc',
  );
});

test.each([
  ['not_found', "This document hasn't synced yet. Try again in a moment."],
  ['invalid', "Couldn't create the link. Check this device's date and time, then try again."],
  ['forbidden', "Couldn't create the link. Try again."],
])('a create refused as %s says so', (reason, text) => {
  expect(createLinkFailure(new Error(reason))).toBe(text);
});

test('a network failure asks to try again', () => {
  expect(createLinkFailure(new TypeError('Failed to fetch'))).toBe(
    "Couldn't create the link. Try again.",
  );
});
