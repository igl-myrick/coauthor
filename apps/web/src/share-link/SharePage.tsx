import { useRouteContext } from '@tanstack/react-router';
import { useState } from 'react';
import { OpenSharedDocument } from './OpenSharedDocument';
import { ToDocuments } from './ToDocuments';
import '../auth/SignInPage.css';
import './SharePage.css';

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
