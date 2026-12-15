import type { Uuid } from '@coauthor/shared';
import { useNavigate, useRouteContext } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useDocumentRow } from '../editor/use-document-row';
import { useOwnRole } from '../editor/use-own-role';

const SLOW_AFTER_MS = 10_000;

/**
 * Waits for a shared document to reach this device, then replaces the page with it, so Back
 * doesn't return to a used link. It needs the user's own grant as well as the document:
 * opening sooner would say the document isn't on this device. The tab keeps the link until
 * then, so a reload can open it again.
 */
export function Arriving({ documentId, userId }: { documentId: Uuid; userId: Uuid }) {
  const { db, waitingLink } = useRouteContext({ from: '__root__' });
  const navigate = useNavigate();
  const document = useDocumentRow(db, documentId);
  const role = useOwnRole(db, documentId, userId);
  const here = document != null && role != null;
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!here) return;
    waitingLink.clear();
    void navigate({ to: '/documents/$documentId', params: { documentId }, replace: true });
  }, [here, documentId, navigate, waitingLink]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSlow(true);
    }, SLOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);

  if (!slow) return null;
  return (
    <p className="share-page-note">
      This is taking longer than usual. The document will appear in your list when it&apos;s ready.
    </p>
  );
}
