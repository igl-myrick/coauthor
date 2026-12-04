import { randomBytes } from 'node:crypto';
import type { Role } from '@coauthor/shared';
import postgres from 'postgres';
import { afterAll } from 'vitest';

const DB_URL =
  process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const options = { onnotice: () => {} };

/** Connection as `postgres` (owner of public objects, bypasses RLS). */
export const sql: postgres.Sql = postgres(DB_URL, options);

// GoTrue inserts users as supabase_auth_admin; `postgres` is not a member of that role,
// so impersonating it needs a connection of its own. Opened on first use.
let authAdminSql: postgres.Sql | undefined;
function authAdmin(): postgres.Sql {
  if (!authAdminSql) {
    const url = new URL(DB_URL);
    url.username = 'supabase_auth_admin';
    url.password = 'postgres';
    authAdminSql = postgres(url.toString(), options);
  }
  return authAdminSql;
}

afterAll(async () => {
  await Promise.all([sql.end(), authAdminSql?.end()]);
});

export async function createUser(
  opts: {
    email?: string;
    name?: string;
    avatarUrl?: string;
    confirmed?: boolean;
    ssoUser?: boolean;
    asAuthAdmin?: boolean;
  } = {},
): Promise<string> {
  const email = opts.email ?? `user-${randomBytes(4).toString('hex')}@example.com`;
  const meta = { full_name: opts.name ?? 'Test User', avatar_url: opts.avatarUrl ?? null };
  const insert = (db: postgres.Sql | postgres.TransactionSql) => db<{ id: string }[]>`
    insert into auth.users (id, aud, role, email, raw_user_meta_data, is_sso_user, email_confirmed_at)
    values (
      gen_random_uuid(), 'authenticated', 'authenticated', ${email},
      ${db.json(meta)}, ${opts.ssoUser ?? false},
      case when ${opts.confirmed === false} then null else now() end
    )
    returning id`;
  const rows = opts.asAuthAdmin ? await authAdmin().begin((tx) => insert(tx)) : await insert(sql);
  return rows[0]!.id;
}

/** A tag unique to this test run, for names and emails that must not collide. */
export const runId = randomBytes(4).toString('hex');
let emailCount = 0;

/** An email address no other test run or call uses. */
export function uniqueEmail(label: string): string {
  return `${label}-${runId}-${emailCount++}@example.com`;
}

/** Deletes the Auth user as `supabase_auth_admin` in one transaction, as GoTrue does. */
export async function deleteAuthUser(id: string): Promise<void> {
  await authAdmin().begin(async (tx) => {
    await tx`delete from auth.users where id = ${id}`;
  });
}

async function asRole<T>(
  role: 'authenticated' | 'anon',
  userId: string | null,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
  opts: { readOnly?: boolean } = {},
): Promise<T> {
  // Carried out of begin() rather than returned from it: begin's return type unwraps
  // arrays of promises, which doesn't match T for a generic callback.
  let result!: T;
  await sql.begin(async (tx) => {
    // As PostgREST runs RPCs on stable functions.
    if (opts.readOnly) await tx`set transaction read only`;
    // The role is one of two literals, so unsafe() here takes no outside input.
    await tx.unsafe(`set local role ${role}`);
    await (userId === null
      ? tx`select set_config('request.jwt.claims', json_build_object('role', ${role}::text)::text, true)`
      : tx`select set_config('request.jwt.claims', json_build_object('sub', ${userId}::text, 'role', ${role}::text)::text, true)`);
    result = await fn(tx);
  });
  return result;
}

/**
 * Runs `fn` in one committed transaction as the signed-in user `userId`. With
 * `readOnly`, the transaction is read-only.
 */
export function asUser<T>(
  userId: string,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
  opts: { readOnly?: boolean } = {},
): Promise<T> {
  return asRole('authenticated', userId, fn, opts);
}

class Rollback extends Error {}

/**
 * Runs `fn` as `postgres` in one transaction, then rolls it back, so a test can change
 * global state (such as sync_horizon) without other tests seeing it. Returns what `fn`
 * returned.
 */
export async function rolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  let result!: T;
  try {
    await sql.begin(async (tx) => {
      result = await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result;
}

/** Runs `fn` in one committed transaction as a signed-out visitor. */
export function asAnon<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return asRole('anon', null, fn);
}

export async function newId(): Promise<string> {
  const [row] = await sql<{ id: string }[]>`select public._uuidv7() as id`;
  return row!.id;
}

/** Inserts a live document and its owner grant directly, in one transaction. */
export async function seedDocument(
  ownerId: string,
  opts: { title?: string } = {},
): Promise<{ docId: string; ownerGrantId: string }> {
  const docId = await newId();
  const ownerGrantId = await newId();
  await sql.begin(async (tx) => {
    await tx`insert into public.documents (id, title) values (${docId}, ${opts.title ?? ''})`;
    await tx`
      insert into public.access_grants
        (id, resource_type, resource_id, principal_type, principal_id, role, granted_by)
      values (${ownerGrantId}, 'document', ${docId}, 'user', ${ownerId}, 'owner', ${ownerId})`;
  });
  return { docId, ownerGrantId };
}

/** Inserts a live non-owner grant directly. Returns the grant ID. */
export async function seedGrant(
  docId: string,
  userId: string,
  role: Exclude<Role, 'owner'>,
): Promise<string> {
  const id = await newId();
  await sql`
    insert into public.access_grants
      (id, resource_type, resource_id, principal_type, principal_id, role)
    values (${id}, 'document', ${docId}, 'user', ${userId}, ${role})`;
  return id;
}

/** Inserts a live share link directly (its token is never needed). Returns the link ID. */
export async function seedShareLink(
  docId: string,
  createdBy: string,
  role: Exclude<Role, 'owner'> = 'viewer',
): Promise<string> {
  const [r] = await sql<{ id: string }[]>`
    insert into public.share_links (resource_type, resource_id, token_hash, role, created_by)
    values ('document', ${docId}, extensions.gen_random_bytes(32), ${role}, ${createdBy})
    returning id`;
  return r!.id;
}
