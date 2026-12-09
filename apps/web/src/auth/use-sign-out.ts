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
 * Signs this device out (`signOut` in `session.ts`), then lets the signed-in guard send the
 * tab to sign-in. `message` says why it didn't, when it didn't.
 */
export function useSignOut(): {
  signOut: () => Promise<void>;
  pending: boolean;
  message: string | null;
} {
  // Under the signed-in layout (the account menu): its user is the one signing out.
  const { supabase, db, content, userId } = useRouteContext({ from: '/_signed-in' });
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const signOut = async () => {
    setMessage(null);
    setPending(true);
    try {
      await signOutDevice(supabase, db, content, userId);
      // The signed-in guard now finds no user and sends this tab to sign-in.
      await router.invalidate();
    } catch (error) {
      setMessage(
        error instanceof UnsyncedChangesError
          ? unsyncedMessage(error.count)
          : "Couldn't sign out. Try again.",
      );
      setPending(false);
    }
  };

  return { signOut, pending, message };
}
