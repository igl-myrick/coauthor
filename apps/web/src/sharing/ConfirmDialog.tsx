import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useLayout } from '../shell/layout';
import './ConfirmDialog.css';

/**
 * A confirmation (managing collaborators design, "The confirmation dialog"): a modal
 * `alertdialog` above whatever opened it, mounted to open and unmounted to close. Focus starts
 * on Cancel, the safer choice, and goes back to what opened it, or to `fallbackFocus` when
 * that is gone. Escape cancels; a backdrop click does nothing, since it needs a decision.
 */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  tone,
  onConfirm,
  onCancel,
  fallbackFocus,
}: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  tone: 'primary' | 'danger';
  onConfirm: () => void;
  onCancel: () => void;
  fallbackFocus?: () => HTMLElement | null;
}) {
  const titleId = useId();
  const bodyId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const phone = useLayout() === 'phone';
  // Read when closing, so the latest fallback is used.
  const fallbackRef = useRef(fallbackFocus);
  useLayoutEffect(() => {
    fallbackRef.current = fallbackFocus;
  });

  useLayoutEffect(() => {
    const opener = window.document.activeElement;
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) dialog.showModal();
    cancelRef.current?.focus();
    return () => {
      // Closed first: while it is the top modal, everything under it is inert and can't take
      // focus, and removing it from the page would then drop focus to the body.
      if (dialog?.open === true) dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      else fallbackRef.current?.()?.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-layout={phone ? 'phone' : 'wide'}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
      // Never reaches the share dialog's backdrop handler.
      onClick={(event) => {
        event.stopPropagation();
      }}
    >
      <div className="confirm-dialog-body">
        <h2 id={titleId}>{title}</h2>
        <div id={bodyId}>{body}</div>
        <div className="confirm-dialog-actions">
          <button ref={cancelRef} type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={tone === 'danger' ? 'btn confirm-dialog-danger' : 'btn btn-primary'}
            data-tone={tone === 'danger' ? 'danger' : undefined}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
