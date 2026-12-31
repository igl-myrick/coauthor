import type { Uuid } from '@coauthor/shared';
import { signedInUserId, type LocalDatabase } from '@coauthor/sync';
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
  // Still looking, or signed out: the route's guard is about to move the tab.
  if (signedIn !== true) return <DocumentFrame />;
  // An owner loses a document only by deleting it forever themselves.
  if (lastSeen !== null && lastSeen.role !== 'owner') {
    return <LostAccessPage title={lastSeen.title} />;
  }
  return (
    <DocumentFrame action={<BackToDocuments />}>
      This document isn&apos;t on this device.
    </DocumentFrame>
  );
}
