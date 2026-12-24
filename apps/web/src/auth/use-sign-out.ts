import type { Uuid } from '@coauthor/shared';
import { UnsyncedChangesError } from '@coauthor/sync';
import { useRouteContext, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { signOut as signOutDevice } from './session';

function unsyncedMessage(count: number): string {
  return count === 1
    ? "1 change hasn't synced yet. You can sign out once it has."
    : `${count} changes haven't synced yet. You can sign out once they have.`;
}

/**
 * Signs this device, whose user is `userId`, out (`signOut` in `session.ts`), then lets the
 * route's guard send the tab to sign-in. `message` says why it didn't, when it didn't.
 */
export function useSignOut(userId: Uuid): {
  signOut: () => Promise<void>;
  pending: boolean;
  message: string | null;
} {
  const { supabase, db, content } = useRouteContext({ from: '__root__' });
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const signOut = async () => {
    setMessage(null);
    setPending(true);
    try {
      await signOutDevice(supabase, db, content, userId);
      // The route's guard now finds no user and sends this tab to sign-in.
      await router.invalidate();
    } catch (error) {
      setMessage(
        error instanceof UnsyncedChangesError
          ? unsyncedMessage(error.documents.length)
          : "Couldn't sign out. Try again.",
      );
      setPending(false);
    }
  };

  return { signOut, pending, message };
}
