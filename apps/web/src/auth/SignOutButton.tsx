import { UnsyncedChangesError } from '@coauthor/sync';
import { useRouteContext, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { signOut } from './session';

function unsyncedMessage(count: number): string {
  return count === 1
    ? "1 change hasn't synced yet. You can sign out once it has."
    : `${count} changes haven't synced yet. You can sign out once they have.`;
}

export function SignOutButton() {
  const { supabase, db } = useRouteContext({ from: '__root__' });
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const onClick = async () => {
    setMessage(null);
    setPending(true);
    try {
      await signOut(supabase, db);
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

  return (
    <>
      <button
        type="button"
        className="btn btn-secondary"
        disabled={pending}
        onClick={() => {
          void onClick();
        }}
      >
        Sign out
      </button>
      {message !== null && (
        <p role="alert" className="error">
          {message}
        </p>
      )}
    </>
  );
}
