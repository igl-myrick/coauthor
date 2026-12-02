import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const DB_URL =
  process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const MIGRATIONS_DIR = fileURLToPath(new URL('../../../supabase/migrations', import.meta.url));

async function newestMigrationVersion(): Promise<string | null> {
  let files: string[];
  try {
    files = await readdir(MIGRATIONS_DIR);
  } catch {
    return null;
  }
  const versions = files
    .map((f) => /^(\d{14})_.*\.sql$/.exec(f)?.[1])
    .filter((v): v is string => v !== undefined)
    .sort();
  return versions.at(-1) ?? null;
}

// Fails fast with an actionable message when the local database is missing or stale.
export default async function setup(): Promise<void> {
  const sql = postgres(DB_URL, { max: 1, connect_timeout: 5, onnotice: () => {} });
  try {
    try {
      await sql`select 1`;
    } catch (cause) {
      throw new Error('Local Supabase is not running. Run: pnpm supabase start', { cause });
    }
    // A missing schema_migrations table means no migration has run yet.
    const [table] = await sql<{ exists: boolean }[]>`
      select to_regclass('supabase_migrations.schema_migrations') is not null as exists`;
    let applied: string | null = null;
    if (table?.exists) {
      const [row] = await sql<{ version: string | null }[]>`
        select max(version) as version from supabase_migrations.schema_migrations`;
      applied = row?.version ?? null;
    }
    if (applied !== (await newestMigrationVersion())) {
      throw new Error('Local database is behind supabase/migrations. Run: pnpm supabase db reset');
    }
  } finally {
    await sql.end();
  }
}
