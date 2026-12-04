// Reads of server state as `postgres` (bypassing RLS), for assertions. Columns come back
// as postgres.js parses them (timestamps as Date, bigints as strings), not in the wire
// format of packages/shared.
import { sql } from './harness';

export type GrantState = {
  id: string;
  role: string;
  revoked_at: Date | null;
  source_link_id: string | null;
  granted_by: string | null;
};

/** The user's grant on the document, live or revoked, if they ever had one. */
export async function grantOf(docId: string, userId: string): Promise<GrantState | undefined> {
  const [g] = await sql<GrantState[]>`
    select id, role, revoked_at, source_link_id, granted_by from public.access_grants
    where resource_type = 'document' and resource_id = ${docId}
      and principal_type = 'user' and principal_id = ${userId}`;
  return g;
}

export type ProfileState = {
  display_name: string;
  email: string | null;
  avatar_url: string | null;
  deleted_at: Date | null;
  change_seq: string | null;
};

export async function profileOf(userId: string): Promise<ProfileState | undefined> {
  const [p] = await sql<ProfileState[]>`
    select display_name, email, avatar_url, deleted_at, change_seq
    from public.profiles where id = ${userId}`;
  return p;
}

/** The newest share link on the document. */
export async function linkIdOf(docId: string): Promise<string> {
  const [l] = await sql<{ id: string }[]>`
    select id from public.share_links where resource_id = ${docId} order by created_at desc limit 1`;
  return l!.id;
}
