// The test kit for the server's tests: local Supabase's URL and keys, a Postgres
// connection as `postgres` for seeding, and signed-in test users.
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, inject } from 'vitest';
// The keys `inject` reads are declared there; this makes them visible wherever the kit is used.
import type {} from './global-setup';
import { createConfirmedUser } from './local-stack';

export const supabaseUrl = inject('supabaseUrl');
export const anonKey = inject('anonKey');
export const serviceRoleKey = inject('serviceRoleKey');
/** Connection string for `collab_server`, the role the server runs as. */
export const serverDatabaseUrl = inject('serverDatabaseUrl');

/** Connection as `postgres`, for seeding and inspecting. Bypasses RLS. */
export const adminSql: postgres.Sql = postgres(inject('adminDatabaseUrl'), {
  onnotice: () => {},
});

afterAll(async () => {
  await adminSql.end();
});

async function authPost(path: string, key: string, body: unknown): Promise<unknown> {
  const res = await fetch(`${supabaseUrl}/auth/v1${path}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Auth ${path} failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function createAuthUser(): Promise<{ id: string; email: string; password: string }> {
  const email = `server-${randomBytes(6).toString('hex')}@example.com`;
  const password = randomBytes(18).toString('base64url');
  const id = await createConfirmedUser(
    { supabaseUrl, serviceRoleKey },
    { email, password, displayName: 'Server Test User' },
  );
  return { id, email, password };
}

/** Creates a confirmed user (and so its profile) without signing in. Returns its ID. */
export async function createUser(): Promise<string> {
  return (await createAuthUser()).id;
}

/**
 * Creates a confirmed user through the Auth admin API and signs it in once. Sign-ins are
 * rate limited, so sign in only users whose token a test needs, once per file.
 */
export async function createSignedInUser(): Promise<{ id: string; token: string }> {
  const { id, email, password } = await createAuthUser();
  const session = (await authPost('/token?grant_type=password', anonKey, {
    email,
    password,
  })) as { access_token: string };
  return { id, token: session.access_token };
}

export type GrantRole = 'editor' | 'commenter' | 'viewer';

/** Inserts a live document and its owner grant. Returns the document ID. */
export async function seedDocument(ownerId: string): Promise<string> {
  let docId = '';
  await adminSql.begin(async (tx) => {
    const [d] = await tx<{ id: string }[]>`
      insert into public.documents (id) values (public._uuidv7()) returning id`;
    docId = d!.id;
    await tx`
      insert into public.access_grants
        (id, resource_type, resource_id, principal_type, principal_id, role, granted_by)
      values (public._uuidv7(), 'document', ${docId}, 'user', ${ownerId}, 'owner', ${ownerId})`;
  });
  return docId;
}

/** Inserts a live non-owner grant. */
export async function seedGrant(docId: string, userId: string, role: GrantRole): Promise<void> {
  await adminSql`
    insert into public.access_grants
      (id, resource_type, resource_id, principal_type, principal_id, role)
    values (public._uuidv7(), 'document', ${docId}, 'user', ${userId}, ${role})`;
}

/** Changes a live non-owner grant's role. */
export async function setGrantRole(docId: string, userId: string, role: GrantRole): Promise<void> {
  await adminSql`
    update public.access_grants set role = ${role}
    where resource_type = 'document' and resource_id = ${docId}
      and principal_type = 'user' and principal_id = ${userId} and revoked_at is null`;
}

/** Revokes a user's live grant on a document. */
export async function revokeGrant(docId: string, userId: string): Promise<void> {
  await adminSql`
    update public.access_grants set revoked_at = now()
    where resource_type = 'document' and resource_id = ${docId}
      and principal_type = 'user' and principal_id = ${userId} and revoked_at is null`;
}

/** Restores a trashed document. */
export async function restoreDocument(docId: string): Promise<void> {
  await adminSql`
    update public.documents set deleted_at = null, updated_at = now()
    where id = ${docId} and deleted_at is not null`;
}

/** Moves a document to Trash. */
export async function trashDocument(docId: string): Promise<void> {
  await adminSql`
    update public.documents set deleted_at = now(), updated_at = now()
    where id = ${docId} and deleted_at is null`;
}

/** Trashes, then purges, a document. */
export async function purgeDocument(docId: string): Promise<void> {
  await trashDocument(docId);
  await adminSql`select public.purge_document(${docId})`;
}

/** Tombstones a user's profile, as account deletion does. */
export async function tombstone(userId: string): Promise<void> {
  await adminSql`select public.delete_account_data(${userId})`;
}

/**
 * Runs `use` with the connection string of a new login role that has no grant to switch to
 * collab_server, then drops the role.
 */
export async function withRoleWithoutGrant<T>(use: (url: string) => Promise<T>): Promise<T> {
  const name = `role_probe_${randomBytes(4).toString('hex')}`;
  const password = randomBytes(16).toString('hex');
  await adminSql.unsafe(`create role ${name} login password '${password}'`);
  const url = new URL(inject('adminDatabaseUrl'));
  url.username = name;
  url.password = password;
  try {
    return await use(url.toString());
  } finally {
    await adminSql.unsafe(`drop role ${name}`);
  }
}
