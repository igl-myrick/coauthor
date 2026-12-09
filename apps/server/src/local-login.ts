// Turns on login for `collab_server` in local Supabase, with a local-only password. Used by
// the test setup and mirrored in scripts/dev.mjs. Never for a hosted project: there the
// maintainer sets a generated password once (server core design, "Turning on login").
import postgres from 'postgres';

/** The password `collab_server` logs in with locally. Never used outside local Supabase. */
export const LOCAL_COLLAB_PASSWORD = 'collab-server-local';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

/** Runs `alter role collab_server login password …` as `postgres` on local Supabase. */
export async function enableLocalLogin(adminDatabaseUrl: string): Promise<void> {
  if (!LOCAL_HOSTS.has(new URL(adminDatabaseUrl).hostname)) {
    throw new Error('Refusing to change collab_server outside local Supabase');
  }
  const sql = postgres(adminDatabaseUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
  try {
    // A constant: ALTER ROLE takes no parameters.
    await sql.unsafe(`alter role collab_server login password '${LOCAL_COLLAB_PASSWORD}'`);
  } finally {
    await sql.end();
  }
}
