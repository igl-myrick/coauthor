// Share links (spec §4.8, §8): online-only data, held by TanStack Query. The owner's RPC
// calls and the rules around a link; `useShareLinks` ties them to the dialog. A link's token
// is only ever returned to the caller, never stored or logged (share links design).

import { toCamelKeys, type ShareLink, type ShareLinkRow, type Uuid } from '@coauthor/shared';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import { reasonOf } from '../supabase-errors';
import type { SharedRole } from './AddPeople';

/** How many days a link works for; `null` never expires. */
export type LinkExpiry = 1 | 7 | 30 | null;

export const LINK_EXPIRIES: readonly { value: LinkExpiry; label: string }[] = [
  { value: 1, label: 'In 1 day' },
  { value: 7, label: 'In 7 days' },
  { value: 30, label: 'In 30 days' },
  { value: null, label: 'Never' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** The query key. It holds the signed-in user, as every online-only query's does. */
export function shareLinksKey(userId: Uuid, documentId: Uuid) {
  return ['list_share_links', userId, documentId] as const;
}

// The client has no generated database types, so each RPC's result is typed here.
type Answer = { data: unknown; error: PostgrestError | null };

/**
 * A document's links that aren't revoked, oldest first, expired ones included. A document the
 * server doesn't have yet (its create is still waiting, or was rejected) has none.
 */
export async function listShareLinks(
  supabase: SupabaseClient,
  documentId: Uuid,
): Promise<ShareLink[]> {
  const { data, error } = (await supabase.rpc('list_share_links', {
    p_resource_id: documentId,
  })) as Answer;
  if (error !== null) {
    if (reasonOf(error) === 'not_found') return [];
    throw error;
  }
  return ((data ?? []) as ShareLinkRow[]).map((row) => toCamelKeys(row));
}

/** Creates a link and returns its token, which the server never shows again. */
export async function createShareLink(
  supabase: SupabaseClient,
  documentId: Uuid,
  role: SharedRole,
  expiry: LinkExpiry,
  now: Date,
): Promise<string> {
  const { data, error } = (await supabase.rpc('create_share_link', {
    p_resource_id: documentId,
    p_role: role,
    ...(expiry === null
      ? {}
      : { p_expires_at: new Date(now.getTime() + expiry * DAY_MS).toISOString() }),
  })) as Answer;
  if (error !== null) throw error;
  return data as string;
}

/** Stops a link, and ends the access of everyone whose grant still comes from it. */
export async function revokeShareLink(supabase: SupabaseClient, linkId: Uuid): Promise<void> {
  const { error } = (await supabase.rpc('revoke_share_link', { p_link_id: linkId })) as Answer;
  if (error !== null) throw error;
}

export function isLinkExpired(link: ShareLink, now: Date): boolean {
  return link.expiresAt !== null && new Date(link.expiresAt).getTime() <= now.getTime();
}

/** The link to send. The token goes after the `#`, which browsers never send to the host. */
export function shareLinkUrl(origin: string, token: string): string {
  return `${origin}/share#${token}`;
}

/** What the dialog says when creating a link failed. */
export function createLinkFailure(error: unknown): string {
  switch (reasonOf(error)) {
    case 'not_found':
      return "This document hasn't synced yet. Try again in a moment.";
    // The role is always one the server takes, so this is an expiry already in the past.
    case 'invalid':
      return "Couldn't create the link. Check this device's date and time, then try again.";
    default:
      return "Couldn't create the link. Try again.";
  }
}
