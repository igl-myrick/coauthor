// Invites (spec §4.7, §8): online-only data, held by TanStack Query and nowhere else. The
// RPC calls and the rules around an invite's address; `useInvites` ties them to the dialog.

import {
  toCamelKeys,
  type CreateInviteResult,
  type Invite,
  type InviteRow,
  type Uuid,
} from '@coauthor/shared';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { SharedRole } from './AddPeople';

/**
 * Whether `text` looks like a whole email address. Stricter than the server, which takes any
 * domain: a dot inside it keeps half-typed addresses from being offered an invite. Nor is one
 * pasted with punctuation around it (`ana@example.com,`, `<ana@example.com>`, `mailto:`): the
 * invite would be stored for an address nobody can sign in with.
 */
export function isCompleteEmail(text: string): boolean {
  return /^(?!')[^@\s<>()[\],;:"\\]+@[^@\s.<>()[\],;:"'\\]+(\.[^@\s.<>()[\],;:"'\\]+)+$/.test(text);
}

/** Whether two addresses are the same to the server (`citext`, trimmed). */
export function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function isExpired(invite: Invite, now: Date): boolean {
  return new Date(invite.expiresAt).getTime() <= now.getTime();
}

/** The query key. It holds the signed-in user, as every online-only query's does. */
export function invitesKey(userId: Uuid, documentId: Uuid) {
  return ['list_invites', userId, documentId] as const;
}

/**
 * The reason an RPC refused: its error's message, up to the detail some database functions
 * add after a colon.
 */
function reasonOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('message' in error)) return null;
  return typeof error.message === 'string' ? (error.message.split(':')[0] ?? null) : null;
}

// The client has no generated database types, so each RPC's result is typed here.
type Answer = { data: unknown; error: PostgrestError | null };

/**
 * A document's pending invites, oldest first, expired ones included. A document the server
 * doesn't have yet (its create is still waiting, or was rejected) has none.
 */
export async function listInvites(supabase: SupabaseClient, documentId: Uuid): Promise<Invite[]> {
  const { data, error } = (await supabase.rpc('list_invites', {
    p_resource_id: documentId,
  })) as Answer;
  if (error !== null) {
    if (reasonOf(error) === 'not_found') return [];
    throw error;
  }
  return ((data ?? []) as InviteRow[]).map((row) => toCamelKeys(row));
}

/** Invites an address, or gives its one account the role directly (`kind: 'grant'`). */
export async function createInvite(
  supabase: SupabaseClient,
  documentId: Uuid,
  email: string,
  role: SharedRole,
): Promise<CreateInviteResult> {
  const { data, error } = (await supabase.rpc('create_invite', {
    p_resource_id: documentId,
    p_email: email.trim(),
    p_role: role,
  })) as Answer;
  if (error !== null) throw error;
  return data as CreateInviteResult;
}

export async function revokeInvite(supabase: SupabaseClient, inviteId: Uuid): Promise<void> {
  const { error } = (await supabase.rpc('revoke_invite', { p_invite_id: inviteId })) as Answer;
  if (error !== null) throw error;
}

/** What the dialog says when inviting `email` failed. */
export function inviteFailure(error: unknown, email: string): string {
  switch (reasonOf(error)) {
    case 'not_found':
      return "This document hasn't synced yet. Try again in a moment.";
    case 'invalid':
      return "That email address doesn't look right.";
    case 'owner_rule':
      return "That's your own email address.";
    case 'ambiguous_email':
      return 'More than one account uses that address. Search again and choose one.';
    default:
      return `Couldn't invite ${email}. Try again.`;
  }
}
