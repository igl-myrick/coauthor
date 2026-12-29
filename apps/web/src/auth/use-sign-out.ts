import type { Uuid } from '@coauthor/shared';
import {
  noticesWithoutCopy,
  UnsyncedChangesError,
  UserChangedError,
  type Agreed,
  type DocumentAtRisk,
} from '@coauthor/sync';
import { useRouteContext, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { signOut as signOutDevice } from './session';
import { waitForUploads } from './wait-for-uploads';

type Step =
  | { kind: 'idle' }
  /** Reading what is at risk, or clearing the device. */
  | { kind: 'working' }
  | { kind: 'waiting' }
  | { kind: 'asking'; documents: readonly DocumentAtRisk[]; knownNotices: readonly Uuid[] };

export type SignOut = {
  signOut: () => Promise<void>;
  /** From the press until it ends, the question included. */
  pending: boolean;
  /** Waiting for changes to upload: show "Signing out…". */
  waiting: boolean;
  /** Says why it failed, when it did. */
  message: string | null;
  /** The documents that would lose something: show `SignOutDialog`. `null` when not asking. */
  asking: {
    documents: readonly DocumentAtRisk[];
    confirm: () => void;
    cancel: () => void;
  } | null;
};

/**
 * Signs this device, whose user is `userId`, out (sign-out design): waits a little for changes
 * to upload, asks about the documents still at risk, clears the device (`signOut` in
 * `session.ts`), then lets the route's guard send the tab to sign-in. If the screen goes before
 * the clear starts, it stops.
 */
export function useSignOut(userId: Uuid): SignOut {
  const { supabase, db, content, syncNow, uploadNow, sessionStatus } = useRouteContext({
    from: '__root__',
  });
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [message, setMessage] = useState<string | null>(null);
  /** The wait in progress. */
  const wait = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      wait.current?.abort();
    },
    [],
  );

  const fail = (error: unknown) => {
    console.warn('Signing out failed', error);
    setMessage("Couldn't sign out. Try again.");
    setStep({ kind: 'idle' });
  };

  const clear = async (agreed: readonly Agreed[], knownNotices: readonly Uuid[]) => {
    setStep({ kind: 'working' });
    try {
      await signOutDevice(supabase, db, content, userId, { agreed, knownNotices });
      // The route's guard now finds no user and sends this tab to sign-in.
      await router.invalidate();
    } catch (error) {
      if (error instanceof UnsyncedChangesError) {
        // Something else is at risk since the user was asked, or since the wait.
        setStep({ kind: 'asking', documents: error.documents, knownNotices });
      } else if (error instanceof UserChangedError) {
        // Another tab switched accounts: the guard shows the new one.
        setStep({ kind: 'idle' });
        await router.invalidate();
      } else fail(error);
    }
  };

  const signOut = async () => {
    if (step.kind !== 'idle') return;
    setMessage(null);
    setStep({ kind: 'working' });
    const { signal } = (wait.current = new AbortController());
    let knownNotices: Uuid[];
    let left: DocumentAtRisk[];
    try {
      // One from before was on its document all along, so only a newer one is asked about.
      knownNotices = await noticesWithoutCopy(db);
      left = await waitForUploads({
        db,
        content,
        syncNow,
        uploadNow,
        sessionStatus,
        onWaiting: () => {
          setStep({ kind: 'waiting' });
        },
        knownNotices,
        signal,
      });
    } catch (error) {
      if (!signal.aborted) fail(error);
      return;
    }
    if (left.length > 0) setStep({ kind: 'asking', documents: left, knownNotices });
    else await clear([], knownNotices);
  };

  return {
    signOut,
    pending: step.kind !== 'idle',
    waiting: step.kind === 'waiting',
    message,
    asking:
      step.kind === 'asking'
        ? {
            documents: step.documents,
            confirm: () => {
              void clear(step.documents, step.knownNotices);
            },
            cancel: () => {
              setStep({ kind: 'idle' });
            },
          }
        : null,
  };
}
