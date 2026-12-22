import type { ProfileSearchResult, Uuid } from '@coauthor/shared';
import { isRejectedCreate, transferOwnership } from '@coauthor/sync';
import { useNavigate, useRouteContext, useRouterState } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';
import { displayTitle } from '../documents/display-title';
import { useDocumentRow } from '../editor/use-document-row';
import { useOwnRole } from '../editor/use-own-role';
import { useLayout } from '../shell/layout';
import { useUiStore } from '../ui-store';
import { AddPeople } from './AddPeople';
import { AllowCopies } from './AllowCopies';
import { CollaboratorList } from './CollaboratorList';
import { ConfirmDialog } from './ConfirmDialog';
import { leaveAndGo } from './leave';
import { leaveMayLoseEdits } from './leave-risk';
import { LeaveSection } from './LeaveSection';
import { PendingInvites } from './PendingInvites';
import { isLinkExpired } from './share-links';
import { ShareLinks } from './ShareLinks';
import { useOpenConnections } from './use-open-connection';
import { useDocumentCollaborators } from './collaborators';
import { useAnnouncement } from './use-announcement';
import { useInvites } from './use-invites';
import { useShareLinks } from './use-share-links';
import './ShareDialog.css';

/** A confirmation the dialog is showing. */
type Confirming =
  | { kind: 'transfer'; principalId: Uuid; name: string }
  | { kind: 'revoke'; name: string; revoke: () => void }
  | { kind: 'leave' };

/**
 * The share dialog for one document, while `ShareDialog` has it open. The owner adds people
 * and manages collaborators; everyone else sees who has access (managing collaborators
 * design, "Who sees what"). A role change while it is open switches the mode in place.
 */
export function OpenShareDialog({ documentId }: { documentId: Uuid }) {
  const { db, userId, content } = useRouteContext({ from: '/_signed-in' });
  const navigate = useNavigate();
  const connections = useOpenConnections(content, documentId, userId);
  const closeShare = useUiStore((state) => state.closeShare);
  const document = useDocumentRow(db, documentId);
  const role = useOwnRole(db, documentId, userId);
  const phone = useLayout() === 'phone';
  const headingId = useId();
  const collaborators = useDocumentCollaborators(db, documentId);
  // People added here, by their search result, until their profile reaches the device.
  const [standIns, setStandIns] = useState<ReadonlyMap<Uuid, ProfileSearchResult>>(new Map());
  const ownEmail = useKeyedLiveQuery(
    userId,
    async () => (await db.profiles.get(userId))?.email ?? null,
    [db],
  );
  const documentSynced = document == null ? undefined : document.syncState === 'synced';
  const invites = useInvites({
    userId,
    documentId,
    owner: role === 'owner',
    documentSynced,
    collaborators: collaborators ?? [],
    standIns,
  });
  const shareLinks = useShareLinks({
    userId,
    documentId,
    owner: role === 'owner',
    documentSynced,
  });
  const { spoken, announce } = useAnnouncement();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);

  // Focus goes back to what opened the dialog, however it closes. Closed first: while it is
  // an open modal everything under it is inert, so the opener couldn't take focus, and
  // removing the dialog would then drop focus to the body.
  useLayoutEffect(() => {
    const opener = window.document.activeElement;
    return () => {
      const dialog = dialogRef.current;
      if (dialog?.open === true) dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  // A pull can trash, purge or remove the document, or end this user's access. A document
  // whose create the server rejected can't be shared.
  const gone =
    document === null ||
    (document !== undefined && (document.purgedAt !== null || document.deletedAt !== null)) ||
    isRejectedCreate(document) ||
    role === null;
  const owner = role === 'owner';
  // A confirmation belongs to the role it was asked for: a transfer or revoke to the owner, Leave to
  // anyone else. If the role changes under it (a pull), it goes without acting.
  const [askedAsOwner, setAskedAsOwner] = useState(owner);
  if (askedAsOwner !== owner) {
    setAskedAsOwner(owner);
    setConfirming(null);
  }

  // A control that had focus can go with a mode switch (a transfer): keep focus in the dialog.
  useEffect(() => {
    const active = window.document.activeElement;
    if (active === null || active === window.document.body) dialogRef.current?.focus();
  }, [owner]);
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

  // Not before the role is known: focus goes in on opening, to the search field if there is one.
  if (document === undefined || document === null || role === undefined || gone) return null;

  // Only a press and release both on the backdrop close the dialog. The content fills the
  // dialog, so the dialog element itself is the target only outside it; a drag that starts
  // inside (selecting text) never closes it.
  const onBackdrop = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === event.currentTarget && pressedOn.current === event.currentTarget) {
      closeShare();
    }
  };

  const transferTo = async (principalId: Uuid, name: string) => {
    try {
      await transferOwnership(db, documentId, principalId);
      announce(`${name} is now the owner`);
    } catch (error) {
      console.warn('Transferring ownership failed', error);
      announce(`Couldn't make ${name} the owner. Try again.`);
    }
  };

  const searchField = () =>
    dialogRef.current?.querySelector<HTMLElement>('input[type="search"]') ?? null;

  return (
    // The backdrop click is a pointer shortcut; Escape and the Close button do the same.
    <dialog
      ref={(element) => {
        // Kept after unmount, so the focus return above can still close it.
        if (element === null || element.open) return;
        dialogRef.current = element;
        element.showModal();
        // Start where the work is: the search field (the Close button comes first in order),
        // or the dialog itself when there is none.
        (
          element.querySelector<HTMLInputElement>('input[type="search"]:not(:disabled)') ?? element
        ).focus();
      }}
      className="share-dialog"
      // Focusable, so focus can stay in the dialog when a control under it is disabled.
      tabIndex={-1}
      data-layout={phone ? 'phone' : 'wide'}
      aria-labelledby={headingId}
      // A nested confirmation's own cancel and close reach here too (React dispatches them
      // through the component tree): only this dialog's own close the share dialog.
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        closeShare();
      }}
      onClose={(event) => {
        if (event.target === event.currentTarget) closeShare();
      }}
      onPointerDown={(event) => {
        pressedOn.current = event.target;
      }}
      onClick={onBackdrop}
    >
      <div className="share-dialog-body">
        <header className="share-dialog-header">
          <h2 id={headingId}>
            {`${owner ? 'Share' : 'People with access to'} "${displayTitle(document.title)}"`}
          </h2>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Close"
            onClick={closeShare}
          >
            <X size={18} strokeWidth={1.75} aria-hidden />
          </button>
        </header>
        {!owner && <p className="share-dialog-note">Only the owner can share this document.</p>}
        {owner && (
          <AddPeople
            db={db}
            documentId={documentId}
            userId={userId}
            collaborators={collaborators ?? []}
            invites={invites}
            ownEmail={ownEmail ?? null}
            onAdded={(person) => {
              setStandIns((current) => new Map(current).set(person.id, person));
            }}
            announce={announce}
          />
        )}
        <CollaboratorList
          userId={userId}
          entries={collaborators ?? []}
          standIns={standIns}
          manage={
            owner
              ? {
                  db,
                  documentId,
                  announce,
                  onTransfer: (principalId, name) => {
                    setConfirming({ kind: 'transfer', principalId, name });
                  },
                  onRevoke: (name, revoke) => {
                    setConfirming({ kind: 'revoke', name, revoke });
                  },
                  searchField,
                }
              : null
          }
        />
        {owner && (
          <PendingInvites
            invites={invites}
            title={document.title}
            announce={announce}
            searchField={searchField}
          />
        )}
        {owner && (
          <ShareLinks db={db} documentId={documentId} shareLinks={shareLinks} announce={announce} />
        )}
        {owner && (
          <AllowCopies db={db} documentId={documentId} allowCopies={document.allowCopies} />
        )}
        {role !== null && role !== undefined && role !== 'owner' && (
          <LeaveSection
            onLeave={() => {
              setConfirming({ kind: 'leave' });
            }}
          />
        )}
        <p className="sr-only" role="status">
          {spoken}
        </p>
      </div>
      {confirming?.kind === 'leave' && role !== undefined && role !== null && !owner && (
        <ConfirmDialog
          title={`Leave "${displayTitle(document.title)}"?`}
          body={
            <>
              <p>
                You&apos;ll lose access to this document, and it will be removed from this device.
                The owner can share it with you again.
              </p>
              {leaveMayLoseEdits(role, connections.content, connections.comments) && (
                <p className="share-dialog-note" data-tone="danger">
                  Some of your changes may not have reached the server yet. If you leave now, they
                  may be lost.
                </p>
              )}
            </>
          }
          confirmLabel="Leave"
          tone="danger"
          onCancel={() => {
            setConfirming(null);
          }}
          onConfirm={() => {
            setConfirming(null);
            void leaveAndGo({
              db,
              content,
              documentId,
              goHome: () => navigate({ to: '/' }),
            });
          }}
          fallbackFocus={() => dialogRef.current}
        />
      )}
      {confirming?.kind === 'transfer' && owner && (
        <ConfirmDialog
          title={`Make ${confirming.name} the owner?`}
          body={
            <p>
              {confirming.name} will be able to share, trash and delete this document. You&apos;ll
              become an editor, and only {confirming.name} can make you the owner again.
            </p>
          }
          confirmLabel="Make owner"
          tone="primary"
          onCancel={() => {
            setConfirming(null);
          }}
          onConfirm={() => {
            const { principalId, name } = confirming;
            setConfirming(null);
            void transferTo(principalId, name);
          }}
          fallbackFocus={() => dialogRef.current}
        />
      )}
      {confirming?.kind === 'revoke' && owner && (
        <ConfirmDialog
          title={`Revoke access for ${confirming.name}?`}
          body={
            <>
              <p>
                They&apos;ll lose access right away. Changes they haven&apos;t synced yet won&apos;t
                be saved.
              </p>
              {/* Redeeming a link gives access back, however they first got it. */}
              {shareLinks.links.some((link) => !isLinkExpired(link, new Date())) && (
                <p>
                  A share link to this document still works, so {confirming.name} could join again.
                  Revoke the link too to prevent that.
                </p>
              )}
            </>
          }
          confirmLabel="Revoke access"
          tone="danger"
          onCancel={() => {
            setConfirming(null);
          }}
          onConfirm={() => {
            const { revoke } = confirming;
            setConfirming(null);
            revoke();
          }}
          fallbackFocus={() => dialogRef.current}
        />
      )}
    </dialog>
  );
}
