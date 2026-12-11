import type { JWTVerifyGetKey } from 'jose';

export type ServerConfig = {
  /** Postgres connection string for the `collab_server` role. */
  databaseUrl: string;
  /** The Supabase project URL, e.g. `http://127.0.0.1:54321`. */
  supabaseUrl: string;
  /** Port to listen on; 0 picks a free one. */
  port: number;
  /** Most database connections the pool opens (default `DEFAULT_POOL_MAX`). */
  databasePoolMax?: number;
  /** Milliseconds of quiet before a document's content is stored (default 2000). */
  debounce?: number;
  /** Longest a store waits while edits keep arriving (default 10000). */
  maxDebounce?: number;
  /** Keys to verify tokens with, in place of the project's JWKS (tests). */
  keys?: JWTVerifyGetKey;
};

const DEFAULT_PORT = 1234;

/**
 * The hosted server connects through Supabase's shared pooler in session mode, where every
 * client connection holds one of the project's pooled Postgres connections: 15 on the free
 * (Nano) compute, as of 2026-12-10
 * (https://supabase.com/docs/guides/platform/compute-and-disk). Four for queries, plus a
 * listener each for the startup check and access changes (4.3), is 6 per instance, so two
 * instances overlapping during a Render deploy still fit.
 */
export const DEFAULT_POOL_MAX = 4;

/** Reads the server's configuration from environment variables. */
export function configFromEnv(env: Record<string, string | undefined>): ServerConfig {
  const databaseUrl = env['DATABASE_URL'];
  const supabaseUrl = env['SUPABASE_URL'];
  const missing = [
    ...(databaseUrl ? [] : ['DATABASE_URL']),
    ...(supabaseUrl ? [] : ['SUPABASE_URL']),
  ];
  if (!databaseUrl || !supabaseUrl) {
    throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  }
  const databasePoolMax = parsePoolMax(env['DATABASE_POOL_MAX']);
  return {
    databaseUrl,
    // One spelling for the key check, the JWKS fetch and the token issuer.
    supabaseUrl: supabaseUrl.replace(/\/+$/, ''),
    port: parsePort(env['PORT']),
    ...(databasePoolMax === undefined ? {} : { databasePoolMax }),
  };
}

function parsePoolMax(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const max = /^[0-9]+$/.test(value) ? Number(value) : NaN;
  if (!(max >= 1 && max <= 100)) {
    throw new Error(`DATABASE_POOL_MAX must be an integer from 1 to 100, not ${value}`);
  }
  return max;
}

function parsePort(value: string | undefined): number {
  if (!value) return DEFAULT_PORT;
  const port = /^[0-9]+$/.test(value) ? Number(value) : NaN;
  if (!(port <= 65535)) throw new Error(`PORT must be an integer from 0 to 65535, not ${value}`);
  return port;
}
