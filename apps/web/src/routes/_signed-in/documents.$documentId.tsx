import { createFileRoute, useRouteContext } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { displayTitle } from '../../documents/display-title';

export const Route = createFileRoute('/_signed-in/documents/$documentId')({
  component: DocumentPage,
});

// A placeholder so New document and the list's rows have somewhere to go. Task 2.3 replaces
// this component with the editor and keeps the path.
function DocumentPage() {
  const { documentId } = Route.useParams();
  const { db } = useRouteContext({ from: '/_signed-in' });
  // `null`, not `undefined`, once read: `undefined` means still loading.
  const doc = useLiveQuery(
    async () => (await db.documents.get(documentId)) ?? null,
    [db, documentId],
  );

  if (doc === undefined) return null;
  if (doc === null || doc.purgedAt !== null) {
    return <p>This document isn&apos;t on this device.</p>;
  }
  return <h1>{displayTitle(doc.title)}</h1>;
}
