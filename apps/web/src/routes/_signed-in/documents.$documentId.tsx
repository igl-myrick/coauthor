import { createFileRoute, useRouteContext } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { DocumentScreen } from '../../editor/DocumentScreen';
import { useOwnRole } from '../../editor/use-own-role';

export const Route = createFileRoute('/_signed-in/documents/$documentId')({
  // On phones the document header is the top bar (design system §4.5).
  staticData: { ownTopBar: true },
  component: DocumentPage,
});

function DocumentPage() {
  const { documentId } = Route.useParams();
  const { db, userId } = useRouteContext({ from: '/_signed-in' });
  // `null`, not `undefined`, once read: `undefined` means still loading.
  const document = useLiveQuery(
    async () => (await db.documents.get(documentId)) ?? null,
    [db, documentId],
  );
  const role = useOwnRole(db, documentId, userId);

  if (document === undefined || role === undefined) return null;
  if (document === null || document.purgedAt !== null) {
    return <p>This document isn&apos;t on this device.</p>;
  }
  // Only the owner may open a trashed document (spec §2); 4.8 adds the full-page state.
  if (document.deletedAt !== null && role !== 'owner') {
    return <p>This document is in Trash.</p>;
  }
  // Keyed, so another document gets a fresh screen and content session.
  return <DocumentScreen key={documentId} db={db} document={document} role={role} />;
}
