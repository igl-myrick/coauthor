// Before the server's tests: local Supabase must be up with every migration applied.
// Turns on login for `collab_server` with a local-only password, and hands the local
// project's URL and keys to the tests.
import { execFileSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import type { TestProject } from 'vitest/node';

const DB_URL =
  process.env['SUPABASE_DB_URL'] ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const MIGRATIONS_DIR = fileURLToPath(new URL('../../../../supabase/migrations', import.meta.url));

/** The password `collab_server` logs in with locally. Never used outside local Supabase. */
const LOCAL_COLLAB_PASSWORD = 'collab-server-local';

declare module 'vitest' {
  export interface ProvidedContext {
    supabaseUrl: string;
    anonKey: string;
    serviceRoleKey: string;
    adminDatabaseUrl: string;
    serverDatabaseUrl: string;
  }
}

async function newestMigrationVersion(): Promise<string | null> {
  const files = await readdir(MIGRATIONS_DIR);
  const versions = files
    .map((f) => /^(\d{14})_.*\.sql$/.exec(f)?.[1])
    .filter((v): v is string => v !== undefined)
    .sort();
  return versions.at(-1) ?? null;
}

/** The local project's URL and keys: from the environment, else from `supabase status`. */
function localProject(): { supabaseUrl: string; anonKey: string; serviceRoleKey: string } {
  const env = process.env;
  const fromEnv = {
    supabaseUrl: env['SUPABASE_URL'],
    anonKey: env['SUPABASE_ANON_KEY'],
    serviceRoleKey: env['SUPABASE_SERVICE_ROLE_KEY'],
  };
  if (fromEnv.supabaseUrl && fromEnv.anonKey && fromEnv.serviceRoleKey) {
    return {
      supabaseUrl: fromEnv.supabaseUrl,
      anonKey: fromEnv.anonKey,
      serviceRoleKey: fromEnv.serviceRoleKey,
    };
  }
  const out = execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'env'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    // pnpm is a .cmd script on Windows, which only runs through a shell.
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const vars = new Map([...out.matchAll(/^([A-Z_]+)="(.*)"$/gm)].map((m) => [m[1], m[2]]));
  const supabaseUrl = vars.get('API_URL');
  const anonKey = vars.get('ANON_KEY');
  const serviceRoleKey = vars.get('SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    throw new Error('Could not read the local project keys from `supabase status`.');
  }
  return { supabaseUrl, anonKey, serviceRoleKey };
}

export default async function setup(project: TestProject): Promise<void> {
  const sql = postgres(DB_URL, { max: 1, connect_timeout: 5, onnotice: () => {} });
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
    // A constant: ALTER ROLE takes no parameters.
    await sql.unsafe(`alter role collab_server login password '${LOCAL_COLLAB_PASSWORD}'`);
  } finally {
    await sql.end();
  }

  const serverUrl = new URL(DB_URL);
  serverUrl.username = 'collab_server';
  serverUrl.password = LOCAL_COLLAB_PASSWORD;
  const local = localProject();
  project.provide('adminDatabaseUrl', DB_URL);
  project.provide('serverDatabaseUrl', serverUrl.toString());
  project.provide('supabaseUrl', local.supabaseUrl);
  project.provide('anonKey', local.anonKey);
  project.provide('serviceRoleKey', local.serviceRoleKey);
}
