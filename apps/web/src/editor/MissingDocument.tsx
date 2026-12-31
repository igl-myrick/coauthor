import type { Uuid } from '@coauthor/shared';
import { signedInUserId, type LocalDatabase } from '@coauthor/sync';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';
import { BackToDocuments } from './BackToDocuments';
import { DocumentFrame } from './DocumentFrame';
import { LostAccessPage } from './LostAccessPage';
import type { LastSeen } from './use-last-seen';

/**
 * What shows for a document that isn't on this device (lost-access page design, "When it
 * shows"). Render it only once the document is known to be gone: signing out clears the
 * documents and the user together, so the user read from here on is never the one from before.
 */
export function MissingDocument({
  db,
  userId,
  lastSeen,
}: {
  db: LocalDatabase;
  userId: Uuid;
  /** The document as this tab last had it, if it did. */
  lastSeen: LastSeen | null;
}) {
  const signedIn = useKeyedLiveQuery(userId, async () => (await signedInUserId(db)) === userId, [
    db,
  ]);
  // A sign-out takes the documents too, so from then on a missing one says nothing about access,
  // also once the same user is back.
  const [signedOut, setSignedOut] = useState(false);
  if (signedIn === false && !signedOut) setSignedOut(true);
  // The route's guard moves the tab, or gives it the new user. Only the tab that signs out runs
  // it by itself; this one may be another.
  const router = useRouter();
  useEffect(() => {
    if (signedIn === false) void router.invalidate();
  }, [signedIn, router]);

  // Still looking, or signed out: the guard is about to act.
  if (signedIn !== true) return <DocumentFrame />;
  // An owner loses a document only by deleting it forever themselves.
  if (lastSeen !== null && lastSeen.role !== 'owner' && !signedOut) {
    return <LostAccessPage title={lastSeen.title} />;
  }
  return (
    <DocumentFrame action={<BackToDocuments />}>
      This document isn&apos;t on this device.
    </DocumentFrame>
  );
}
