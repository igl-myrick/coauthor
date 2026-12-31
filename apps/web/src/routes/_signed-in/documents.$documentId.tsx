import type { Uuid } from '@coauthor/shared';
import { createFileRoute, useRouteContext } from '@tanstack/react-router';
import { useSelectedThread } from '../../comments/use-selected-thread';
import { DocumentFrame } from '../../editor/DocumentFrame';
import { DocumentScreen } from '../../editor/DocumentScreen';
import { MissingDocument } from '../../editor/MissingDocument';
import { TrashedPage } from '../../editor/TrashedPage';
import { useDocumentRow } from '../../editor/use-document-row';
import { useLastSeen } from '../../editor/use-last-seen';
import { useOwnRole } from '../../editor/use-own-role';

export const Route = createFileRoute('/_signed-in/documents/$documentId')({
  // On phones the document header is the top bar (design system §4.5), in every state.
  staticData: { ownTopBar: true },
  // The selected comment thread (comments design, "A thread"): a string, else absent.
  validateSearch: (search: Record<string, unknown>): { comment?: string } =>
    typeof search['comment'] === 'string' ? { comment: search['comment'] } : {},
  component: DocumentPage,
});

function DocumentPage() {
  const { userId } = useRouteContext({ from: '/_signed-in' });
  // Keyed, so nothing read for one user is ever taken as another's (lost-access page design).
  return <DocumentForUser key={userId} userId={userId} />;
}

function DocumentForUser({ userId }: { userId: Uuid }) {
  const { documentId } = Route.useParams();
  const { db, content, outdated, syncNow } = useRouteContext({ from: '/_signed-in' });
  const { supabase } = useRouteContext({ from: '__root__' });
  const document = useDocumentRow(db, documentId);
  const role = useOwnRole(db, documentId, userId);
  const lastSeen = useLastSeen(documentId, userId, document, role);
  const { selected, select } = useSelectedThread();

  if (document === null || (document !== undefined && document.purgedAt !== null)) {
    // Keyed, so each document's message is its own and takes focus anew.
    return <MissingDocument key={documentId} db={db} userId={userId} lastSeen={lastSeen} />;
  }
  if (document === undefined || role === undefined) return <DocumentFrame />;
  // Only the owner may open a trashed document (spec §2).
  if (document.deletedAt !== null && role !== 'owner') {
    return <TrashedPage db={db} document={document} />;
  }
  // Keyed, so another document gets a fresh screen and its own lease.
  return (
    <DocumentScreen
      key={documentId}
      db={db}
      supabase={supabase}
      content={content}
      outdated={outdated}
      userId={userId}
      document={document}
      role={role}
      syncNow={syncNow}
      selectedThread={selected}
      onSelectThread={select}
    />
  );
}
