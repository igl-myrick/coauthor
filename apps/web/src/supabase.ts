import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SupabaseConfig = { url: string; publishableKey: string };

/** Reads the Supabase URL and publishable key from Vite's env (see `.env.example`). */
export function readSupabaseConfig(env: Record<string, unknown>): SupabaseConfig {
  const url = env.VITE_SUPABASE_URL;
  const publishableKey = env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (typeof url !== 'string' || url === '') {
    throw new Error('VITE_SUPABASE_URL is not set; see apps/web/.env.example');
  }
  if (typeof publishableKey !== 'string' || publishableKey === '') {
    throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY is not set; see apps/web/.env.example');
  }
  return { url, publishableKey };
}

/**
 * The app's one Supabase client. OAuth uses PKCE: the provider returns to the app with a
 * `?code=` the client exchanges for a session on load (`detectSessionInUrl`). Supabase is
 * used for auth and online-only RPCs; document content never goes through it.
 */
export function createSupabase(config: SupabaseConfig): SupabaseClient {
  // Without generated database types, createClient infers its schema generic as `any`, which
  // this rule flags against SupabaseClient's own defaults; the two are the same client.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const client: SupabaseClient = createClient(config.url, config.publishableKey, {
    auth: {
      flowType: 'pkce',
      detectSessionInUrl: true,
      persistSession: true,
      autoRefreshToken: true,
      storageKey: 'coauthor:auth',
    },
  });
  return client;
}
