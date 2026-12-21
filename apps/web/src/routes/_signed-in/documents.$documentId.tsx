import { createFileRoute, useRouteContext } from '@tanstack/react-router';
import { useSelectedThread } from '../../comments/use-selected-thread';
import { DocumentFrame } from '../../editor/DocumentFrame';
import { DocumentScreen } from '../../editor/DocumentScreen';
import { TrashedPage } from '../../editor/TrashedPage';
import { useDocumentRow } from '../../editor/use-document-row';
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
  const { documentId } = Route.useParams();
  const { db, userId, content, outdated, syncNow } = useRouteContext({ from: '/_signed-in' });
  const { supabase } = useRouteContext({ from: '__root__' });
  const document = useDocumentRow(db, documentId);
  const role = useOwnRole(db, documentId, userId);
  const { selected, select } = useSelectedThread();

  if (document === undefined || role === undefined) return <DocumentFrame />;
  if (document === null || document.purgedAt !== null) {
    return <DocumentFrame>This document isn&apos;t on this device.</DocumentFrame>;
  }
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
