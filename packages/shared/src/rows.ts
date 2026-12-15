// Rows of the synced tables as the server sends them (spec §4.2–4.5, §6.3).
//
// Push results and pull pages carry each row as `to_jsonb` of its Postgres row, so the
// keys are the column names (snake_case), timestamps are ISO 8601 strings, and bigints
// are JSON numbers. `packages/sync` converts these to camelCase for Dexie (spec §5).
//
// Each type has a runtime list of its keys next to it. A db test compares that list with
// the keys a pull returns, so a column added in a migration fails the tests until the
// type here is updated too.

import type { CamelKeys } from './keys';

/** A timestamptz as `to_jsonb` writes it: an ISO 8601 string. */
export type Timestamp = string;

/** A UUID (UUIDv7 for client-generated IDs; profiles use the Auth user ID). */
export type Uuid = string;

/** What a principal may do with a resource (spec §2). */
export type Role = 'viewer' | 'commenter' | 'editor' | 'owner';

/**
 * `change_seq` is stamped at commit (spec §4.1), so it is `null` in a push result, whose
 * row is read inside the pushing transaction, and a number in every pulled row.
 */
export type ChangeSeq = number | null;

/** `public.documents` (spec §4.3). */
export type DocumentRow = {
  id: Uuid;
  title: string;
  allow_copies: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
  content_edited_at: Timestamp | null;
  deleted_at: Timestamp | null;
  deleted_by: Uuid | null;
  purged_at: Timestamp | null;
  version: number;
  change_seq: ChangeSeq;
};

export const DOCUMENT_ROW_KEYS = [
  'id',
  'title',
  'allow_copies',
  'created_at',
  'updated_at',
  'content_edited_at',
  'deleted_at',
  'deleted_by',
  'purged_at',
  'version',
  'change_seq',
] as const satisfies readonly (keyof DocumentRow)[];

/** `public.access_grants` (spec §4.4). */
export type AccessGrantRow = {
  id: Uuid;
  resource_type: 'document';
  resource_id: Uuid;
  principal_type: 'user';
  principal_id: Uuid;
  role: Role;
  source_link_id: Uuid | null;
  granted_by: Uuid | null;
  created_at: Timestamp;
  updated_at: Timestamp;
  revoked_at: Timestamp | null;
  version: number;
  change_seq: ChangeSeq;
};

export const ACCESS_GRANT_ROW_KEYS = [
  'id',
  'resource_type',
  'resource_id',
  'principal_type',
  'principal_id',
  'role',
  'source_link_id',
  'granted_by',
  'created_at',
  'updated_at',
  'revoked_at',
  'version',
  'change_seq',
] as const satisfies readonly (keyof AccessGrantRow)[];

/** `public.document_user_state`: one user's starred, archived and last-opened state (spec §4.5). */
export type DocumentUserStateRow = {
  user_id: Uuid;
  document_id: Uuid;
  starred: boolean;
  starred_changed_at: Timestamp | null;
  archived: boolean;
  archived_changed_at: Timestamp | null;
  last_opened_at: Timestamp | null;
  change_seq: ChangeSeq;
};

export const DOCUMENT_USER_STATE_ROW_KEYS = [
  'user_id',
  'document_id',
  'starred',
  'starred_changed_at',
  'archived',
  'archived_changed_at',
  'last_opened_at',
  'change_seq',
] as const satisfies readonly (keyof DocumentUserStateRow)[];

/**
 * `public.profiles` (spec §4.2). A tombstone (account deletion) has `deleted_at` set and
 * `email` and `avatar_url` null; show it, like a missing profile, as "Unknown user".
 */
export type ProfileRow = {
  id: Uuid;
  display_name: string;
  avatar_url: string | null;
  email: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
  change_seq: ChangeSeq;
  deleted_at: Timestamp | null;
};

/** One result of `search_profiles` (spec §8): never a tombstone, so `email` is always set. */
export type ProfileSearchRow = {
  id: Uuid;
  display_name: string;
  email: string;
  avatar_url: string | null;
};

export type ProfileSearchResult = CamelKeys<ProfileSearchRow>;

/**
 * `public.invites` (spec §4.7), as `list_invites` returns it: the document's invites that are
 * neither accepted nor revoked, expired ones included. Online-only, never in Dexie.
 */
export type InviteRow = {
  id: Uuid;
  resource_type: 'document';
  resource_id: Uuid;
  email: string;
  role: Exclude<Role, 'owner'>;
  invited_by: Uuid;
  created_at: Timestamp;
  expires_at: Timestamp;
  accepted_at: Timestamp | null;
  accepted_by: Uuid | null;
  revoked_at: Timestamp | null;
};

export const INVITE_ROW_KEYS = [
  'id',
  'resource_type',
  'resource_id',
  'email',
  'role',
  'invited_by',
  'created_at',
  'expires_at',
  'accepted_at',
  'accepted_by',
  'revoked_at',
] as const satisfies readonly (keyof InviteRow)[];

export type Invite = CamelKeys<InviteRow>;

/**
 * What `create_invite` did (spec §4.7): stored an invite, or, when one account has the
 * address, gave that user the role directly.
 */
export type CreateInviteResult =
  { kind: 'grant'; grant_id: Uuid } | { kind: 'invite'; invite_id: Uuid };

/**
 * `public.share_links` (spec §4.8), as `list_share_links` returns it: the document's links that
 * are not revoked, expired ones included. Never with `token_hash`: the token is shown once,
 * when the link is created. Online-only, never in Dexie.
 */
export type ShareLinkRow = {
  id: Uuid;
  resource_type: 'document';
  resource_id: Uuid;
  role: Exclude<Role, 'owner'>;
  created_by: Uuid;
  created_at: Timestamp;
  /** `null` when the link never expires. */
  expires_at: Timestamp | null;
  revoked_at: Timestamp | null;
};

export const SHARE_LINK_ROW_KEYS = [
  'id',
  'resource_type',
  'resource_id',
  'role',
  'created_by',
  'created_at',
  'expires_at',
  'revoked_at',
] as const satisfies readonly (keyof ShareLinkRow)[];

export type ShareLink = CamelKeys<ShareLinkRow>;

export const PROFILE_ROW_KEYS = [
  'id',
  'display_name',
  'avatar_url',
  'email',
  'created_at',
  'updated_at',
  'change_seq',
  'deleted_at',
] as const satisfies readonly (keyof ProfileRow)[];
