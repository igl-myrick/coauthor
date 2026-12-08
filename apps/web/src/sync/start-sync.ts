import { createSyncWorker, type LocalDatabase, type SyncWorker } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseTransport } from './supabase-transport';

/**
 * Starts this tab's sync worker; one tab per origin runs at a time (Web Locks). Returns
 * `null`, with a warning, where Web Locks are missing: they need a secure context, so a
 * plain-HTTP LAN address (phone testing) runs the app without syncing. Lives as long as the
 * page: the worker itself handles sign-out and a change of user.
 */
export function startSync(
  db: LocalDatabase,
  supabase: SupabaseClient,
  options: { locks?: Pick<LockManager, 'request'> | undefined } = {},
): SyncWorker | null {
  // `navigator.locks` is undefined outside a secure context, whatever its type says.
  const locks = 'locks' in options ? options.locks : (navigator.locks as LockManager | undefined);
  if (locks === undefined) {
    console.warn('Syncing is off: Web Locks need a secure context (HTTPS or localhost).');
    return null;
  }
  const worker = createSyncWorker(db, createSupabaseTransport(supabase), { locks });
  worker.start();
  // An expired session pauses the worker until `syncNow`. A refreshed token ends the pause;
  // sign-in does too, through `onSignedIn` in main.tsx once the device is bound to the user.
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'TOKEN_REFRESHED') void worker.syncNow();
  });
  return worker;
}
