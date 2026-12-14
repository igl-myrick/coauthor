import type { ProfileSearchResult, Uuid } from '@coauthor/shared';
import { useRouteContext, useRouterState } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { displayTitle } from '../documents/display-title';
import { useDocumentRow } from '../editor/use-document-row';
import { useOwnRole } from '../editor/use-own-role';
import { useLayout } from '../shell/layout';
import { useUiStore } from '../ui-store';
import { AddPeople } from './AddPeople';
import { CollaboratorList } from './CollaboratorList';
import { useDocumentCollaborators } from './collaborators';
import { useAnnouncement } from './use-announcement';
import './ShareDialog.css';

/** The share dialog for one document, while `ShareDialog` has it open. */
export function OpenShareDialog({ documentId }: { documentId: Uuid }) {
  const { db, userId } = useRouteContext({ from: '/_signed-in' });
  const closeShare = useUiStore((state) => state.closeShare);
  const document = useDocumentRow(db, documentId);
  const role = useOwnRole(db, documentId, userId);
  const phone = useLayout() === 'phone';
  const headingId = useId();
  const collaborators = useDocumentCollaborators(db, documentId);
  // People added here, by their search result, until their profile reaches the device.
  const [standIns, setStandIns] = useState<ReadonlyMap<Uuid, ProfileSearchResult>>(new Map());
  const { spoken, announce } = useAnnouncement();
  const dialogRef = useRef<HTMLDialogElement | null>(null);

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
  const pressedOn = useRef<EventTarget | null>(null);
  useEffect(() => {
    if (pathname !== openedAt.current) closeShare();
  }, [pathname, closeShare]);

  if (document === undefined || document === null || gone) return null;

  // Only a press and release both on the backdrop close the dialog. The content fills the
  // dialog, so the dialog element itself is the target only outside it; a drag that starts
  // inside (selecting text) never closes it.
  const onBackdrop = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === event.currentTarget && pressedOn.current === event.currentTarget) {
      closeShare();
    }
  };

  return (
    // The backdrop click is a pointer shortcut; Escape and the Close button do the same.
    <dialog
      ref={(element) => {
        dialogRef.current = element;
        if (element === null || element.open) return;
        element.showModal();
        // Start where the work is: the search field (the Close button comes first in order).
        element.querySelector<HTMLInputElement>('input[type="search"]:not(:disabled)')?.focus();
      }}
      className="share-dialog"
      // Focusable, so focus can stay in the dialog when a control under it is disabled.
      tabIndex={-1}
      data-layout={phone ? 'phone' : 'wide'}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        closeShare();
      }}
      onClose={closeShare}
      onPointerDown={(event) => {
        pressedOn.current = event.target;
      }}
      onClick={onBackdrop}
    >
      <div className="share-dialog-body">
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
        <AddPeople
          db={db}
          documentId={documentId}
          userId={userId}
          collaborators={collaborators ?? []}
          onAdded={(person) => {
            setStandIns((current) => new Map(current).set(person.id, person));
          }}
          announce={announce}
        />
        <CollaboratorList
          userId={userId}
          entries={collaborators ?? []}
          standIns={standIns}
          manage={
            role === 'owner'
              ? {
                  db,
                  documentId,
                  announce,
                  onTransfer: () => undefined,
                  searchField: () =>
                    dialogRef.current?.querySelector<HTMLElement>('input[type="search"]') ?? null,
                }
              : null
          }
        />
        <p className="sr-only" role="status">
          {spoken}
        </p>
      </div>
    </dialog>
  );
}
