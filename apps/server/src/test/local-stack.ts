// Local Supabase for tests, without Vitest: its URL and keys, the checks that it is up and
// migrated, and confirmed test users. The server's Vitest setup and the web app's Playwright
// setup both use it. Never for a hosted project.
import { execSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { LOCAL_COLLAB_PASSWORD } from '../local-login';

export { enableLocalLogin } from '../local-login';

/** Connection string for `postgres` on local Supabase. */
export const ADMIN_DATABASE_URL =
  process.env['SUPABASE_DB_URL'] ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const MIGRATIONS_DIR = fileURLToPath(new URL('../../../../supabase/migrations', import.meta.url));

export type LocalProject = {
  supabaseUrl: string;
  anonKey: string;
  publishableKey: string;
  serviceRoleKey: string;
};

const NO_KEYS = 'Could not read the local project keys from `supabase status`.';

/** Reads the project's URL and keys from `supabase status -o env` output. */
export function parseStatusEnv(output: string): LocalProject {
  const vars = new Map([...output.matchAll(/^([A-Z_]+)="(.*)"$/gm)].map((m) => [m[1], m[2]]));
  const supabaseUrl = vars.get('API_URL');
  const anonKey = vars.get('ANON_KEY');
  const publishableKey = vars.get('PUBLISHABLE_KEY');
  const serviceRoleKey = vars.get('SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !publishableKey || !serviceRoleKey) throw new Error(NO_KEYS);
  return { supabaseUrl, anonKey, publishableKey, serviceRoleKey };
}

/** The local project's URL and keys: from the environment, else from `supabase status`. */
export function localProject(): LocalProject {
  const env = process.env;
  const supabaseUrl = env['SUPABASE_URL'];
  const anonKey = env['SUPABASE_ANON_KEY'];
  const publishableKey = env['SUPABASE_PUBLISHABLE_KEY'];
  const serviceRoleKey = env['SUPABASE_SERVICE_ROLE_KEY'];
  if (supabaseUrl && anonKey && publishableKey && serviceRoleKey) {
    return { supabaseUrl, anonKey, publishableKey, serviceRoleKey };
  }
  // Through a shell, since pnpm is a .cmd script on Windows. The command is a constant.
  const out = execSync('pnpm exec supabase status -o env', {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return parseStatusEnv(out);
}

async function newestMigrationVersion(): Promise<string | null> {
  const files = await readdir(MIGRATIONS_DIR);
  const versions = files
    .map((f) => /^(\d{14})_.*\.sql$/.exec(f)?.[1])
    .filter((v): v is string => v !== undefined)
    .sort();
  return versions.at(-1) ?? null;
}

/** Fails with the fix to run when local Supabase is down or behind `supabase/migrations`. */
export async function checkLocalDatabase(adminDatabaseUrl: string): Promise<void> {
  const sql = postgres(adminDatabaseUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
  try {
    try {
      await sql`select 1`;
    } catch (cause) {
      throw new Error('Local Supabase is not running. Run: pnpm supabase start', { cause });
    }
    const [row] = await sql<{ version: string | null }[]>`
      select max(version) as version from supabase_migrations.schema_migrations`;
    if ((row?.version ?? null) !== (await newestMigrationVersion())) {
      throw new Error('Local database is behind supabase/migrations. Run: pnpm supabase db reset');
    }
  } finally {
    await sql.end();
  }
}

/** The connection string for `collab_server`, the role the server runs as. */
export function serverDatabaseUrlFor(adminDatabaseUrl: string): string {
  const url = new URL(adminDatabaseUrl);
  url.username = 'collab_server';
  url.password = LOCAL_COLLAB_PASSWORD;
  return url.toString();
}

/** Creates a confirmed user (and so its profile) through the admin API. Returns its ID. */
export async function createConfirmedUser(
  project: Pick<LocalProject, 'supabaseUrl' | 'serviceRoleKey'>,
  options: { email: string; password: string; displayName: string },
): Promise<string> {
  const key = project.serviceRoleKey;
  const res = await fetch(`${project.supabaseUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: options.email,
      password: options.password,
      email_confirm: true,
      user_metadata: { full_name: options.displayName },
    }),
  });
  if (!res.ok) throw new Error(`Creating a user failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}

function tryListen(port: number, host: string): Promise<NodeJS.ErrnoException | null> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', (error: NodeJS.ErrnoException) => {
      resolve(error);
    });
    probe.listen(port, host, () => {
      probe.close(() => {
        resolve(null);
      });
    });
  });
}

/**
 * Fails, naming the port, when anything holds it on loopback or on all interfaces. On Windows
 * a server on all interfaces can bind beside one on 127.0.0.1, and the browser would then
 * reach the other one.
 */
export async function assertPortFree(port: number): Promise<void> {
  for (const host of ['127.0.0.1', '::']) {
    const error = await tryListen(port, host);
    if (error?.code === 'EADDRINUSE') {
      throw new Error(`Port ${port} is already in use: stop whatever holds it, then run again.`);
    }
  }
}

/**
 * Changes a user's live grant on a document, found by its title and the user's email, as
 * an owner's change would (end-to-end tests; the share dialog changes roles from task 4.4).
 * `null` revokes it. Fails unless exactly one grant matched.
 */
export async function setLocalGrant(
  adminDatabaseUrl: string,
  options: { documentTitle: string; email: string; role: 'editor' | 'commenter' | 'viewer' | null },
): Promise<void> {
  const sql = postgres(adminDatabaseUrl, { max: 1, onnotice: () => {} });
  try {
    const { documentTitle, email, role } = options;
    const rows = await sql`
      update public.access_grants g
      set role = coalesce(${role}, g.role),
          revoked_at = case when ${role}::text is null then now() else g.revoked_at end
      from public.documents d, auth.users u
      where d.title = ${documentTitle} and u.email = ${email}
        and g.resource_type = 'document' and g.resource_id = d.id
        and g.principal_type = 'user' and g.principal_id = u.id
        and g.role <> 'owner' and g.revoked_at is null
      returning g.id`;
    if (rows.length !== 1) throw new Error(`Expected one grant to change, changed ${rows.length}`);
  } finally {
    await sql.end();
  }
}
