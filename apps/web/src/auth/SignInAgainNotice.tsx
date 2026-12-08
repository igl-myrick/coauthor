import { Link } from '@tanstack/react-router';
import { useHasSession } from './session-status';

/**
 * Shown on the signed-in screens when Supabase has no session for the signed-in user: their
 * changes stay on this device but don't sync until they sign in again. The sync status
 * indicator (task 5.2) may take this over.
 */
export function SignInAgainNotice() {
  if (useHasSession() !== false) return null;
  return (
    <div role="status">
      <p>
        Your sign-in has ended, so changes aren&apos;t syncing. They&apos;re kept on this device.
      </p>
      <Link to="/sign-in">Sign in again</Link>
    </div>
  );
}
