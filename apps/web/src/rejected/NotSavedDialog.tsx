import type { Uuid } from '@coauthor/shared';
import {
  dismissRejectedChanges,
  isRejectedCreate,
  retryCreate,
  type LocalDatabase,
} from '@coauthor/sync';
import { X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { displayTitle } from '../documents/display-title';
import { useDocumentRow } from '../editor/use-document-row';
import { ConfirmDialog } from '../sharing/ConfirmDialog';
import { useLayout } from '../shell/layout';
import { useRejectedChanges } from './use-rejected-changes';
import './NotSavedDialog.css';

/**
 * Says which changes to a document weren't saved, and why (rejected changes design, "The
 * dialog"). Dismiss forgets them; closing doesn't. For a document whose create the server
 * rejected, it offers Retry and Discard instead. Mounted to open and unmounted to close; it
 * asks to close by itself when there is nothing left to say.
 */
export function NotSavedDialog({
  db,
  documentId,
  announce,
  onClose,
  onDiscard,
  fallbackFocus,
}: {
  db: LocalDatabase;
  documentId: Uuid;
  /** Says something once the dialog has closed. */
  announce: (text: string) => void;
  onClose: () => void;
  /** The user confirmed discarding the document. Called after `onClose`. */
  onDiscard: () => void;
  /** Takes focus when what opened the dialog has gone, or is about to. */
  fallbackFocus: () => HTMLElement | null;
}) {
  const document = useDocumentRow(db, documentId);
  const changes = useRejectedChanges(db, documentId);
  const phone = useLayout() === 'phone';
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOn = useRef<EventTarget | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);

  const create = isRejectedCreate(document);
  const loading = document === undefined || changes === undefined;
  const settled = !loading && (document === null || (!create && changes.mutationIds.length === 0));

  // The badge or banner that opened the dialog goes with the last change, perhaps a moment
  // after the dialog: focus must not be left on it.
  const openerGoes = useRef(false);
  const fallbackRef = useRef(fallbackFocus);
  useLayoutEffect(() => {
    fallbackRef.current = fallbackFocus;
  });
  // Closed first, the confirmation over it too: while either is an open modal, everything
  // under it is inert and can't take focus.
  useLayoutEffect(() => {
    const opener = window.document.activeElement;
    return () => {
      const dialog = dialogRef.current;
      for (const nested of dialog?.querySelectorAll('dialog') ?? []) nested.close();
      if (dialog?.open === true) dialog.close();
      if (!openerGoes.current && opener instanceof HTMLElement && opener.isConnected) {
        opener.focus();
      } else {
        fallbackRef.current()?.focus();
      }
    };
  }, []);

  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!settled) return;
    openerGoes.current = true;
    onCloseRef.current();
  }, [settled]);

  // Another tab's Retry can swap the buttons under the user: keep focus in the dialog. A
  // confirmation to discard goes with the create it was about.
  const [askedOfCreate, setAskedOfCreate] = useState(create);
  if (askedOfCreate !== create) {
    setAskedOfCreate(create);
    setDiscarding(false);
  }
  useEffect(() => {
    const active = window.document.activeElement;
    if (active === null || active === window.document.body) dialogRef.current?.focus();
  }, [create]);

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

  if (loading || settled || document === null) return null;
  const title = displayTitle(document.title);

  const dismiss = async () => {
    setProblem(null);
    try {
      // Only what the dialog shows. One that arrives now keeps it open.
      await dismissRejectedChanges(db, changes.mutationIds);
      announce('Dismissed');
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
      openerGoes.current = changes.mutationIds.length === 0;
      onClose();
    } catch (error) {
      console.warn('Retrying a rejected create failed', error);
      setProblem("Couldn't retry this. Try again.");
    }
  };

  return (
    // The backdrop click is a pointer shortcut; Escape and the Close button do the same.
    <dialog
      ref={(element) => {
        // Kept after unmount, so the focus return above can still close it.
        if (element === null || element.open) return;
        dialogRef.current = element;
        element.showModal();
        (element.querySelector<HTMLElement>('.btn-primary') ?? element).focus();
      }}
      className="not-saved-dialog"
      tabIndex={-1}
      data-layout={phone ? 'phone' : 'wide'}
      aria-labelledby={headingId}
      // The confirmation's own events reach here too, through the component tree.
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onPointerDown={(event) => {
        pressedOn.current = event.target;
      }}
      onClick={(event) => {
        // A press and release both outside the content, so a drag out of it doesn't close.
        if (event.target === event.currentTarget && pressedOn.current === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="not-saved-dialog-body">
        <header className="not-saved-dialog-header">
          <h2 id={headingId}>
            {create ? `"${title}" isn't saved to the server` : `Changes not saved to "${title}"`}
          </h2>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Close"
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
              The server didn&apos;t accept this new document, so it&apos;s only on this device and
              nobody else can open it.
            </p>
          )}
          {changes.words.length > 0 && (
            <ul>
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
            <button type="button" className="btn btn-primary" onClick={() => void dismiss()}>
              Dismiss
            </button>
          )}
        </div>
      </div>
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
    </dialog>
  );
}
