import { createFileRoute, useRouteContext } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { DocumentHeader } from '../../editor/DocumentHeader';
import { DocumentScreen } from '../../editor/DocumentScreen';
import { useDocumentRow } from '../../editor/use-document-row';
import { useOwnRole } from '../../editor/use-own-role';

export const Route = createFileRoute('/_signed-in/documents/$documentId')({
  // On phones the document header is the top bar (design system §4.5), in every state.
  staticData: { ownTopBar: true },
  component: DocumentPage,
});

function DocumentPage() {
  const { documentId } = Route.useParams();
  const { db, userId, content, outdated } = useRouteContext({ from: '/_signed-in' });
  const document = useDocumentRow(db, documentId);
  const role = useOwnRole(db, documentId, userId);

  if (document === undefined || role === undefined) return <DocumentFrame />;
  if (document === null || document.purgedAt !== null) {
    return <DocumentFrame>This document isn&apos;t on this device.</DocumentFrame>;
  }
  // Only the owner may open a trashed document (spec §2); 4.8 adds the full-page state.
  if (document.deletedAt !== null && role !== 'owner') {
    return <DocumentFrame>This document is in Trash.</DocumentFrame>;
  }
  // Keyed, so another document gets a fresh screen and its own lease.
  return (
    <DocumentScreen
      key={documentId}
      db={db}
      content={content}
      outdated={outdated}
      userId={userId}
      document={document}
      role={role}
    />
  );
}

/** The screen around a message (or nothing while loading), so phones keep their menu button. */
function DocumentFrame({ children }: { children?: ReactNode }) {
  return (
    <div className="document-screen">
      <DocumentHeader>{null}</DocumentHeader>
      <div className="document-body">{children !== undefined && <p>{children}</p>}</div>
    </div>
  );
}
