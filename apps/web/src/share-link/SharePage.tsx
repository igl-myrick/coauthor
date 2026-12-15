import type { Uuid } from '@coauthor/shared';
import { Link, useRouteContext, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useHasSession } from '../auth/session-status';
import { useSignOut } from '../auth/use-sign-out';
import { useOnline } from '../net/use-online';
import { Arriving } from './Arriving';
import { askSession, askSessionUntilKnown } from './ask-session';
import { openShareLink } from './open-link';
import { useLinkAccount } from './use-link-account';
import '../auth/SignInPage.css';
import './SharePage.css';

const FAILURES = {
  trashed:
    "This document is in Trash, so it can't be opened. Ask its owner to restore it, then try again.",
  failed: "Couldn't open the document. Try again.",
};

/**
 * The page a share link opens (share links design, "The page a link opens"): it names the
 * account that would get access, and gives it only once the visitor presses `Open document`.
 */
export function SharePage() {
  const { token, userId } = useRouteContext({ from: '/share' });
  // A dead link is forgotten, so the token goes; what happened to it stays on screen.
  const [deadToken, setDeadToken] = useState<string | null>(null);

  return (
    <main className="sign-in">
      <section className="sign-in-card" aria-labelledby="share-title">
        <h1 id="share-title">Open a shared document</h1>
        {deadToken !== null && (token === null || token === deadToken) ? (
          <p role="alert">
            This link doesn&apos;t work. It may have been revoked or expired. Ask the person who
            sent it for a new one.
          </p>
        ) : token === null || userId === undefined ? (
          <p>This link is incomplete. Check that you copied all of it.</p>
        ) : (
          <OpenSharedDocument
            // Another link, or another account, starts over.
            key={`${token} ${userId}`}
            token={token}
            userId={userId}
            onDead={setDeadToken}
          />
        )}
        <ToDocuments />
      </section>
    </main>
  );
}

/** Declining the link, or leaving a page that can do nothing more: the tab forgets it. */
function ToDocuments() {
  const { waitingLink } = useRouteContext({ from: '__root__' });
  return (
    <p className="share-page-note">
      <Link
        to="/"
        onClick={() => {
          waitingLink.clear();
        }}
      >
        Go to your documents
      </Link>
    </p>
  );
}

function OpenSharedDocument({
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
  const { signOut, pending: signingOut, message: signOutMessage } = useSignOut(userId);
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
        <button
          type="button"
          className="btn btn-secondary width-100"
          disabled={signingOut}
          onClick={() => {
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
        {opening && <p className="share-page-note">Opening the document…</p>}
        {documentId !== null && <Arriving documentId={documentId} userId={userId} />}
      </div>
    </>
  );
}
