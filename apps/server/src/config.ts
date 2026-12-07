import type { JWTVerifyGetKey } from 'jose';

export type ServerConfig = {
  /** Postgres connection string for the `collab_server` role. */
  databaseUrl: string;
  /** The Supabase project URL, e.g. `http://127.0.0.1:54321`. */
  supabaseUrl: string;
  /** Port to listen on; 0 picks a free one. */
  port: number;
  /** Milliseconds of quiet before a document's content is stored (default 2000). */
  debounce?: number;
  /** Longest a store waits while edits keep arriving (default 10000). */
  maxDebounce?: number;
  /** Keys to verify tokens with, in place of the project's JWKS (tests). */
  keys?: JWTVerifyGetKey;
};

const DEFAULT_PORT = 1234;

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
  return { databaseUrl, supabaseUrl, port: parsePort(env['PORT']) };
}

function parsePort(value: string | undefined): number {
  if (!value) return DEFAULT_PORT;
  const port = /^[0-9]+$/.test(value) ? Number(value) : NaN;
  if (!(port <= 65535)) throw new Error(`PORT must be an integer from 0 to 65535, not ${value}`);
  return port;
}
