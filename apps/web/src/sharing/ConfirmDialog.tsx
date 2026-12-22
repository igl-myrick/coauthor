import { useId, useRef, type ReactNode } from 'react';
import { ModalDialog } from '../shell/ModalDialog';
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
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <ModalDialog
      className="confirm-dialog"
      role="alertdialog"
      labelledBy={titleId}
      describedBy={bodyId}
      backdropCloses={false}
      onClose={onCancel}
      initialFocus={() => cancelRef.current}
      {...(fallbackFocus !== undefined && { fallbackFocus })}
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
    </ModalDialog>
  );
}
