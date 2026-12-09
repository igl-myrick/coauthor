import type { Uuid } from '@coauthor/shared';
import { useRouteContext, useRouterState } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, type MouseEvent } from 'react';
import { displayTitle } from '../documents/display-title';
import { useDocumentRow } from '../editor/use-document-row';
import { useOwnRole } from '../editor/use-own-role';
import { useLayout } from '../shell/layout';
import { useUiStore } from '../ui-store';
import './ShareDialog.css';

/**
 * The share dialog (share dialog design), mounted once in the signed-in layout and open while
 * the UI store names a document. Everything that opens it only sets that ID.
 */
export function ShareDialog() {
  const documentId = useUiStore((state) => state.shareDocumentId);
  if (documentId === null) return null;
  // Keyed, so another document gets a fresh dialog (and fresh stand-in names).
  return <OpenShareDialog key={documentId} documentId={documentId} />;
}

function OpenShareDialog({ documentId }: { documentId: Uuid }) {
  const { db, userId } = useRouteContext({ from: '/_signed-in' });
  const closeShare = useUiStore((state) => state.closeShare);
  const document = useDocumentRow(db, documentId);
  const role = useOwnRole(db, documentId, userId);
  const phone = useLayout() === 'phone';
  const headingId = useId();

  // Focus goes back to what opened the dialog, however it closes.
  useLayoutEffect(() => {
    const opener = window.document.activeElement;
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  // A pull can trash, purge or remove the document, or end this user's ownership.
  const gone =
    document === null ||
    (document !== undefined && (document.purgedAt !== null || document.deletedAt !== null)) ||
    (role !== undefined && role !== 'owner');
  useEffect(() => {
    if (gone) closeShare();
  }, [gone, closeShare]);

  // The dialog belongs to the screen it was opened from.
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const openedAt = useRef(pathname);
  useEffect(() => {
    if (pathname !== openedAt.current) closeShare();
  }, [pathname, closeShare]);

  if (document === undefined || document === null || gone) return null;

  const onBackdrop = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === event.currentTarget) closeShare();
  };

  return (
    // The backdrop click is a pointer shortcut; Escape and the Close button do the same.
    <dialog
      ref={(element) => {
        if (element !== null && !element.open) element.showModal();
      }}
      className="share-dialog"
      data-layout={phone ? 'phone' : 'wide'}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        closeShare();
      }}
      onClose={closeShare}
      onClick={onBackdrop}
    >
      <header className="share-dialog-header">
        <h2 id={headingId}>Share &quot;{displayTitle(document.title)}&quot;</h2>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          aria-label="Close"
          onClick={closeShare}
        >
          <X size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </header>
      <section className="share-dialog-add" aria-label="Add people" />
      <section className="share-dialog-people" aria-labelledby={`${headingId}-people`}>
        <h3 id={`${headingId}-people`}>People with access</h3>
      </section>
    </dialog>
  );
}
