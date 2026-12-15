import { uuidv7 } from '@coauthor/shared';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { openShareLink } from './open-link';

afterEach(() => {
  vi.restoreAllMocks();
});

function answering(answer: { data?: unknown; error?: object | null; status?: number }) {
  const supabase = fakeSupabase();
  supabase.rpc.mockResolvedValue({ data: null, error: null, status: 200, ...answer } as never);
  return supabase;
}

test('opening a link answers with its document', async () => {
  const documentId = uuidv7();
  const supabase = answering({ data: documentId });
  await expect(openShareLink(supabase.client, 'the-token')).resolves.toEqual({ documentId });
  expect(supabase.rpc).toHaveBeenCalledWith('redeem_share_link', { p_token: 'the-token' });
});

test.each([
  ['not_found', 400, undefined, 'dead'],
  ['purged', 400, undefined, 'dead'],
  ['trashed', 400, undefined, 'trashed'],
  ['JWT expired', 401, 'PGRST303', 'signed-out'],
  ['JWT invalid', 400, 'PGRST301', 'signed-out'],
  ['boom', 500, undefined, 'failed'],
  ['forbidden', 400, undefined, 'failed'],
])('%s (%i) is %s %s', async (message, status, code, failure) => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const supabase = answering({ error: { message, code }, status });
  await expect(openShareLink(supabase.client, 'the-token')).resolves.toEqual({ failure });
});

test('a call that never reaches the server is a failure, and the token is not logged', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const supabase = fakeSupabase();
  supabase.rpc.mockRejectedValue(new TypeError('Failed to fetch'));
  await expect(openShareLink(supabase.client, 'the-token')).resolves.toEqual({ failure: 'failed' });
  expect(warn).toHaveBeenCalled();
  expect(warn.mock.calls.flat().map(String).join()).not.toContain('the-token');
});
