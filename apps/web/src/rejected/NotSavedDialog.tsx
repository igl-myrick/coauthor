import type { Uuid } from '@coauthor/shared';
import {
  discardSetAside,
  dismissRejectedChanges,
  isRejectedCreate,
  retryCreate,
  type LocalDatabase,
} from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { X } from 'lucide-react';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { displayTitle } from '../documents/display-title';
import { useDocumentRow } from '../editor/use-document-row';
import { ConfirmDialog } from '../sharing/ConfirmDialog';
import { useAnnouncement } from '../sharing/use-announcement';
import { ModalDialog } from '../shell/ModalDialog';
import { SetAsideItem } from './SetAsideItem';
import { useRefusedEdits, useRejectedChanges } from './use-rejected-changes';
import './NotSavedDialog.css';

/**
 * Says which changes to a document weren't saved, and why (rejected changes design, "The
 * dialog"). Dismiss forgets them; closing doesn't. Refused edits with a kept copy are saved or
 * discarded one by one instead (refused edits design, §5). For a document whose create the server
 * rejected, it offers Retry and Discard. Mounted to open and unmounted to close; it
 * asks to close by itself when there is nothing left to say.
 */
export function NotSavedDialog({
  db,
  supabase,
  hasSession,
  documentId,
  announce,
  onClose,
  onDiscard,
  onSaved,
  fallbackFocus,
}: {
  db: LocalDatabase;
  supabase: SupabaseClient;
  /** Whether saving a copy can ask the server. */
  hasSession: boolean;
  documentId: Uuid;
  /** Says something once the dialog has closed. */
  announce: (text: string) => void;
  onClose: () => void;
  /** The user confirmed discarding the document. Called after `onClose`. */
  onDiscard: () => void;
  /**
   * Refused edits were saved as this new document. Called after `onClose`, and not if the user
   * closed the dialog first.
   */
  onSaved: (copyId: Uuid) => void;
  /** Takes focus when what opened the dialog has gone, or is about to. */
  fallbackFocus: () => HTMLElement | null;
}) {
  const document = useDocumentRow(db, documentId);
  const changes = useRejectedChanges(db, documentId);
  const refused = useRefusedEdits(db, documentId);
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const { spoken, announce: announceHere } = useAnnouncement();

  const create = isRejectedCreate(document);
  const loading = document === undefined || changes === undefined || refused === undefined;
  const nothingLeft = !loading && changes.mutationIds.length === 0 && refused.length === 0;
  const settled = !loading && (document === null || (!create && nothingLeft));

  // The badge or banner that opened the dialog goes with the last change, perhaps a moment
  // after the dialog: focus must not be left on it.
  const openerGoes = useRef(false);

  const onCloseRef = useRef(onClose);
  const onSavedRef = useRef(onSaved);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    onSavedRef.current = onSaved;
  });
  // A save can outlast the dialog. Its document opens unless the user left: the dialog may only
  // have closed by itself, because it saw the saved copy go before the save reported back.
  const open = useRef(true);
  const closedItself = useRef(false);
  useLayoutEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  // The dialog stays, empty, until its owner has closed it, so that it goes after
  // `openerGoes` is set. Before the browser paints, so the empty one never shows.
  useLayoutEffect(() => {
    if (!settled) return;
    openerGoes.current = true;
    closedItself.current = true;
    onCloseRef.current();
  }, [settled]);

  // A confirmation to discard goes with the create it was about.
  const [askedOfCreate, setAskedOfCreate] = useState(create);
  if (askedOfCreate !== create) {
    setAskedOfCreate(create);
    setDiscarding(false);
  }

  // While the changes don't fit, their area takes focus, so the keyboard can scroll it: not
  // every browser makes a scrolling area focusable. The observer also reports once at first.
  const [scrolls, setScrolls] = useState(false);
  const contentRef = useCallback((element: HTMLDivElement) => {
    const observer = new ResizeObserver(() => {
      setScrolls(element.scrollHeight > element.clientHeight);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  if (loading) return null;
  const title = displayTitle(document?.title ?? '');
  const copies = refused.filter(({ copy }) => copy !== null);
  const notices = refused.filter(({ copy }) => copy === null);
  const dismissable = changes.mutationIds.length > 0 || notices.length > 0;

  // Here for while the dialog stays open, when nothing outside it is read out.
  const say = (text: string) => {
    announceHere(text);
    announce(text);
  };

  const saved = (copyId: Uuid) => {
    if (open.current) {
      openerGoes.current = true;
      onCloseRef.current();
    } else if (!closedItself.current) return;
    onSavedRef.current(copyId);
  };

  const dismiss = async () => {
    setProblem(null);
    try {
      // Only what the dialog shows. One that arrives now keeps it open.
      await dismissRejectedChanges(db, changes.mutationIds);
      await discardSetAside(
        db,
        notices.map(({ id }) => id),
      );
      say('Dismissed');
    } catch (error) {
      console.warn('Dismissing rejected changes failed', error);
      setProblem("Couldn't dismiss this. Try again.");
    }
  };

  const retry = async () => {
    setProblem(null);
    try {
      if (!(await retryCreate(db, documentId))) return;
      announce('Trying again');
      // Rejected shares on it keep the badge, and with it what opened the dialog.
      openerGoes.current = nothingLeft;
      onClose();
    } catch (error) {
      console.warn('Retrying a rejected create failed', error);
      setProblem("Couldn't retry this. Try again.");
    }
  };

  return (
    <ModalDialog
      ref={dialogRef}
      className="not-saved-dialog"
      labelledBy={headingId}
      onClose={onClose}
      initialFocus={(dialog) => dialog.querySelector<HTMLElement>('.btn-primary')}
      fallbackFocus={fallbackFocus}
      openerGoes={() => openerGoes.current}
      // Another tab's Retry can swap the buttons under the user, and a copy or Dismiss takes its
      // buttons along when it goes.
      contentKey={`${create} ${dismissable} ${copies.map(({ id }) => id).join(' ')}`}
    >
      {!settled && (
        <div className="not-saved-dialog-body">
          <p className="sr-only" role="status">
            {spoken}
          </p>
          <header className="not-saved-dialog-header">
            <h2 id={headingId}>
              {create ? `"${title}" isn't saved to the server` : `Changes not saved to "${title}"`}
            </h2>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label="Close"
              title="Close"
              onClick={onClose}
            >
              <X size={18} strokeWidth={1.75} aria-hidden />
            </button>
          </header>
          <div
            ref={contentRef}
            className="not-saved-dialog-content"
            {...(scrolls && {
              role: 'region',
              'aria-label': "Changes that weren't saved",
              tabIndex: 0,
            })}
          >
            {create && (
              <p>
                The server didn&apos;t accept this new document, so it&apos;s only on this device
                and nobody else can open it.
              </p>
            )}
            {(refused.length > 0 || changes.words.length > 0) && (
              <ul>
                {refused.map((edits) => (
                  <SetAsideItem
                    key={edits.id}
                    db={db}
                    supabase={supabase}
                    hasSession={hasSession}
                    edits={edits}
                    title={document?.title ?? ''}
                    trashed={document != null && document.deletedAt !== null}
                    dated={edits.copy !== null && copies.length > 1}
                    announce={say}
                    announceHere={announceHere}
                    onSaved={saved}
                    fallbackFocus={() => dialogRef.current}
                  />
                ))}
                {changes.words.map(({ what, why }) => (
                  <li key={`${what}\n${why}`}>
                    <p>{what}</p>
                    <p className="not-saved-dialog-why">{why}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {problem !== null && (
            <p className="not-saved-dialog-problem" role="alert">
              {problem}
            </p>
          )}
          {(create || dismissable) && (
            <div className="not-saved-dialog-actions">
              {create ? (
                <>
                  <button
                    type="button"
                    className="btn confirm-dialog-danger"
                    onClick={() => {
                      setDiscarding(true);
                    }}
                  >
                    Discard
                  </button>
                  <button type="button" className="btn btn-primary" onClick={() => void retry()}>
                    Retry
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={copies.length > 0 ? 'btn' : 'btn btn-primary'}
                  onClick={() => void dismiss()}
                >
                  Dismiss
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {discarding && create && (
        <ConfirmDialog
          title={`Discard "${title}"?`}
          body={
            <p>
              It&apos;s only on this device, so this deletes it and everything in it. This
              can&apos;t be undone.
            </p>
          }
          confirmLabel="Discard"
          tone="danger"
          onCancel={() => {
            setDiscarding(false);
          }}
          onConfirm={() => {
            setDiscarding(false);
            onClose();
            onDiscard();
          }}
          fallbackFocus={() => dialogRef.current}
        />
      )}
    </ModalDialog>
  );
}
