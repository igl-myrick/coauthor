import { uuidv7, type Invite, type InviteRow } from '@coauthor/shared';
import { describe, expect, test } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import {
  createInvite,
  inviteFailure,
  isCompleteEmail,
  isExpired,
  listInvites,
  revokeInvite,
  sameEmail,
} from './invites';

const documentId = uuidv7();
const row: InviteRow = {
  id: uuidv7(),
  resource_type: 'document',
  resource_id: documentId,
  email: 'ana@example.com',
  role: 'editor',
  invited_by: uuidv7(),
  created_at: '2026-12-15T12:00:00Z',
  expires_at: '2027-01-14T12:00:00Z',
  accepted_at: null,
  accepted_by: null,
  revoked_at: null,
};

/** A fake client whose next RPC answers with `data` or fails with `message`. */
function answering(answer: { data?: unknown; message?: string }) {
  const supabase = fakeSupabase();
  supabase.rpc.mockResolvedValue({
    data: answer.data ?? null,
    error: answer.message === undefined ? null : new Error(answer.message),
  } as never);
  return supabase;
}

test.each(['ana@example.com', 'a.b+c@x.co.uk', "o'brien@example.com", 'ana@bücher.example'])(
  '%s is a complete email',
  (text) => {
    expect(isCompleteEmail(text)).toBe(true);
  },
);

test.each([
  'ana',
  'ana@',
  'ana@exam',
  'ana@example.',
  'ana@.com',
  'a b@example.com',
  'a@b@example.com',
  'ana@example.com,',
  'ana@example.com;',
  '<ana@example.com>',
  '"ana@example.com"',
  "'ana@example.com'",
  '(ana@example.com)',
  'mailto:ana@example.com',
])('%s is not a complete email', (text) => {
  expect(isCompleteEmail(text)).toBe(false);
});

test('emails match whatever their case and surrounding spaces', () => {
  expect(sameEmail('Ana@Example.com ', 'ana@example.com')).toBe(true);
  expect(sameEmail('ana@example.com', 'ben@example.com')).toBe(false);
});

test('an invite expires at its expiry time', () => {
  const invite = { expiresAt: row.expires_at } as Invite;
  expect(isExpired(invite, new Date('2027-01-14T11:59:59Z'))).toBe(false);
  expect(isExpired(invite, new Date('2027-01-14T12:00:00Z'))).toBe(true);
});

describe('listInvites', () => {
  test("returns the document's invites in camelCase", async () => {
    const supabase = answering({ data: [row] });
    const invites = await listInvites(supabase.client, documentId);
    expect(supabase.rpc).toHaveBeenCalledWith('list_invites', { p_resource_id: documentId });
    expect(invites).toHaveLength(1);
    expect(invites[0]).toMatchObject({ email: row.email, expiresAt: row.expires_at });
  });

  test("a document the server doesn't have yet has no invites", async () => {
    const supabase = answering({ message: 'not_found' });
    expect(await listInvites(supabase.client, documentId)).toEqual([]);
  });

  test('any other error rejects', async () => {
    const supabase = answering({ message: 'forbidden' });
    await expect(listInvites(supabase.client, documentId)).rejects.toThrow('forbidden');
  });
});

test('createInvite sends the trimmed email and the role', async () => {
  const result = { kind: 'invite', invite_id: row.id };
  const supabase = answering({ data: result });
  expect(await createInvite(supabase.client, documentId, ' ana@example.com ', 'viewer')).toEqual(
    result,
  );
  expect(supabase.rpc).toHaveBeenCalledWith('create_invite', {
    p_resource_id: documentId,
    p_email: 'ana@example.com',
    p_role: 'viewer',
  });
});

test('createInvite and revokeInvite reject with the server error', async () => {
  const supabase = answering({ message: 'trashed' });
  await expect(createInvite(supabase.client, documentId, row.email, 'viewer')).rejects.toThrow(
    'trashed',
  );
  await expect(revokeInvite(supabase.client, row.id)).rejects.toThrow('trashed');
  expect(supabase.rpc).toHaveBeenLastCalledWith('revoke_invite', { p_invite_id: row.id });
});

test.each([
  ['not_found', "This document hasn't synced yet. Try again in a moment."],
  ['invalid', "That email address doesn't look right."],
  ['invalid: no such user', "That email address doesn't look right."],
  ['owner_rule', "That's your own email address."],
  ['ambiguous_email', 'More than one account uses that address. Search again and choose one.'],
  ['Failed to fetch', "Couldn't invite ana@example.com. Try again."],
])('a failed invite (%s) says why', (message, text) => {
  expect(inviteFailure(new Error(message), 'ana@example.com')).toBe(text);
  // Supabase's errors are plain objects in some versions.
  expect(inviteFailure({ message }, 'ana@example.com')).toBe(text);
});

test('a failure that is no error at all is the general one', () => {
  expect(inviteFailure(undefined, 'ana@example.com')).toBe(
    "Couldn't invite ana@example.com. Try again.",
  );
});
