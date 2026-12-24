import type { Uuid } from '@coauthor/shared';
import { useRouteContext, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useHasSession } from '../auth/session-status';
import { SignOutDialog } from '../auth/SignOutDialog';
import { useSignOut } from '../auth/use-sign-out';
import { useOnline } from '../net/use-online';
import { Arriving } from './Arriving';
import { askSession, askSessionUntilKnown } from './ask-session';
import { openShareLink } from './open-link';
import { useLinkAccount } from './use-link-account';

const FAILURES = {
  trashed:
    "This document is in Trash, so it can't be opened. Ask its owner to restore it, then try again.",
  failed: "Couldn't open the document. Try again.",
};

/**
 * Confirms which account gets access through a whole share link, then opens its document.
 * `onDead` says the link will never work.
 */
export function OpenSharedDocument({
  token,
  userId,
  onDead,
}: {
  token: string;
  userId: Uuid;
  onDead: (token: string) => void;
}) {
  const { supabase, sessionStatus, syncNow, waitingLink, onSessionBack } = useRouteContext({
    from: '__root__',
  });
  const router = useRouter();
  const online = useOnline();
  const hasSession = useHasSession();
  const account = useLinkAccount(userId);
  const {
    signOut,
    pending: signingOut,
    waiting,
    message: signOutMessage,
    asking,
  } = useSignOut(userId);
  const [opening, setOpening] = useState(false);
  const [documentId, setDocumentId] = useState<Uuid | null>(null);
  const [failure, setFailure] = useState<keyof typeof FAILURES | null>(null);
  const busy = useRef(false);
  const wasOffline = useRef(false);

  // An ended session goes to sign-in, unless the device was offline: an expired token that
  // couldn't be refreshed looks the same, so Supabase is asked again first.
  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      return;
    }
    if (hasSession !== false) return;
    const toSignIn = () => {
      void router.navigate({ to: '/sign-in', replace: true });
    };
    if (!wasOffline.current) {
      toSignIn();
      return;
    }
    return askSessionUntilKnown(supabase, (session) => {
      wasOffline.current = false;
      if (session !== 'none' && session.user.id === userId) onSessionBack(userId);
      else toSignIn();
    });
  }, [online, hasSession, userId, supabase, onSessionBack, router]);

  const endSession = () => {
    // Not checked again: Supabase may still hold the session the server refused. Saying it
    // ended, in this tab, is also what lets the sign-in page stay open.
    wasOffline.current = false;
    sessionStatus.setState({ hasSession: false });
  };

  /** Whether the document is on its way; a `false` leaves the page ready for another press. */
  const open = async (): Promise<boolean> => {
    // Another tab may have switched accounts since this page named one.
    const session = await askSession(supabase);
    if (session === 'unreachable') {
      setFailure('failed');
      return false;
    }
    if (session === 'none') {
      endSession();
      return false;
    }
    if (session.user.id !== userId) {
      await router.invalidate();
      return false;
    }

    const result = await openShareLink(supabase, token);
    if ('documentId' in result) {
      syncNow();
      setDocumentId(result.documentId);
      return true;
    }
    if (result.failure === 'dead') {
      // Unless another link took its place meanwhile.
      if (waitingLink.read() === token) waitingLink.clear();
      onDead(token);
    } else if (result.failure === 'signed-out') endSession();
    else setFailure(result.failure);
    return false;
  };

  const onOpen = async () => {
    if (busy.current) return;
    busy.current = true;
    setFailure(null);
    setOpening(true);
    const onItsWay = await open();
    if (onItsWay) return;
    busy.current = false;
    setOpening(false);
  };

  if (online && (hasSession !== true || account === undefined)) {
    // Asking Supabase again can take a minute (`askSession`).
    return <p role="status">{hasSession === false ? 'Reconnecting…' : 'Loading…'}</p>;
  }

  const name = account?.name ?? account?.email ?? null;
  let problem: ReactNode = null;
  if (failure !== null) problem = FAILURES[failure];
  else if (signOutMessage !== null) problem = signOutMessage;

  return (
    <>
      {name !== null && (
        <p>
          <span>You&apos;re signed in as {name}</span>
          {account?.name != null && account.email !== null && (
            <>
              <br />
              <span className="text-secondary">{account.email}</span>
            </>
          )}
        </p>
      )}
      <p className="text-secondary">
        Opening it adds the document to your list. People with access to it will see your name.
      </p>
      <div className="sign-in-actions">
        {/* Enabled while opening, so it keeps focus if that fails; a second press is ignored. */}
        <button
          type="button"
          className="btn btn-primary width-100"
          disabled={!online || signingOut}
          onClick={() => {
            void onOpen();
          }}
        >
          Open document
        </button>
        {/* Not `disabled` while signing out: it keeps focus, which the dialog gives back. */}
        <button
          type="button"
          className="btn btn-secondary width-100 share-page-sign-out"
          aria-disabled={signingOut}
          onClick={() => {
            if (signingOut) return;
            setFailure(null);
            waitingLink.askForAccount();
            void signOut();
          }}
        >
          Sign out and use another account
        </button>
      </div>
      {!online && (
        <p className="share-page-note">You&apos;re offline. Connect to open this document.</p>
      )}
      {problem !== null && (
        <p role="alert" className="error share-page-note">
          {problem}
        </p>
      )}
      <div role="status">
        {waiting && <p className="share-page-note">Signing out…</p>}
        {opening && <p className="share-page-note">Opening the document…</p>}
        {documentId !== null && <Arriving documentId={documentId} userId={userId} />}
      </div>
      {asking !== null && (
        <SignOutDialog
          documents={asking.documents}
          onConfirm={asking.confirm}
          onCancel={asking.cancel}
        />
      )}
    </>
  );
}
