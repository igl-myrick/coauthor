import { Link } from '@tanstack/react-router';
import { TriangleAlert } from 'lucide-react';
import { documentsWaiting } from '../shell/sync-words';

/**
 * Shown in the rail's status line when Supabase has no session for the signed-in user: their
 * changes stay on this device but don't sync until they sign in again. The status line gives
 * it its `role="status"`.
 */
export function SignInAgainNotice({ waiting }: { waiting: number }) {
  return (
    <div className="sign-in-again">
      <TriangleAlert className="sign-in-again-icon" size={18} strokeWidth={1.75} aria-hidden />
      <p className="sign-in-again-text">
        Your sign-in has ended, so changes aren&apos;t syncing. They&apos;re kept on this device.
        {waiting > 0 && ` ${documentsWaiting(waiting)}.`}
      </p>
      <Link to="/sign-in">Sign in again</Link>
    </div>
  );
}
