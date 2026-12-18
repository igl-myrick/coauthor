import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useUiStore } from '../ui-store';
import type { ArrangedThreads } from './arrange-threads';
import { CommentThread } from './CommentThread';
import { OffPageThreads } from './OffPageThreads';
import type { ThreadsShared } from './thread-shared';
import './CommentsPanel.css';

/**
 * Threads in a side panel (desktop with less room, tablet) or a bottom sheet (phone), from the
 * header's Comments button (comments design, "Where threads show"). Two views: Open, in document
 * order with detached and waiting threads last, and Resolved, the only place resolved threads
 * show. The sheet is a modal dialog, so nothing behind it can be reached; Escape and the backdrop
 * close it. Closing gives focus back to the Comments button.
 */
export function CommentsPanel({
  variant,
  arranged,
  composer,
  onClose,
  returnFocusTo,
  ...shared
}: {
  variant: 'panel' | 'sheet';
  arranged: ArrangedThreads;
  /** A new thread's composer, at the top of Open; null when none is open. */
  composer: ReactNode;
  onClose: () => void;
  returnFocusTo?: RefObject<HTMLElement | null>;
} & ThreadsShared) {
  const view = useUiStore((state) => state.comments.panelView);
  const setComments = useUiStore((state) => state.setComments);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) dialog.showModal();
  }, [variant]);

  const close = () => {
    // Out of the modal first: while it is open, everything behind it is inert.
    dialogRef.current?.close();
    returnFocusTo?.current?.focus();
    onClose();
  };
  const common: ThreadsShared =
    variant === 'sheet'
      ? {
          ...shared,
          onLeave: () => {
            close();
            shared.onLeave();
          },
        }
      : shared;
  const thread = (kind: 'placed' | 'resolved') => (item: ArrangedThreads['open'][number]) => (
    <CommentThread
      key={item.id}
      thread={item}
      kind={kind}
      {...common}
      selected={shared.selected === item.id}
      onSelect={() => {
        shared.onSelect(item.id);
      }}
    />
  );
  const nothingOpen =
    composer === null &&
    arranged.open.length + arranged.detached.length + arranged.waiting.length === 0;

  const panel = (
    <aside className="comments-panel" data-variant={variant} aria-label="Comments">
      <div className="comments-panel-header">
        <div className="btn-group joined" role="group" aria-label="Show">
          {(['open', 'resolved'] as const).map((name) => (
            <button
              key={name}
              type="button"
              className="btn btn-secondary btn-sm"
              aria-pressed={view === name}
              onClick={() => {
                setComments({ panelView: name });
              }}
            >
              {name === 'open' ? 'Open' : 'Resolved'}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-icon comments-panel-close"
          aria-label="Close comments"
          title="Close comments"
          onClick={close}
        >
          <X size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      <div className="comments-panel-list">
        {view === 'open' ? (
          <>
            {composer}
            {arranged.open.map(thread('placed'))}
            <OffPageThreads arranged={arranged} {...common} />
            {nothingOpen && <p className="comments-panel-empty">No open comments</p>}
          </>
        ) : (
          <>
            {arranged.resolved.map(thread('resolved'))}
            {arranged.resolved.length === 0 && (
              <p className="comments-panel-empty">No resolved comments</p>
            )}
          </>
        )}
      </div>
    </aside>
  );

  if (variant === 'panel') return panel;
  return (
    <dialog
      ref={dialogRef}
      className="comments-sheet"
      aria-label="Comments"
      aria-modal="true"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        // A composer's or thread's own Escape has been handled already.
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        // The dialog's own box is only its backdrop: the sheet fills the rest.
        if (event.target === event.currentTarget) close();
      }}
    >
      {panel}
    </dialog>
  );
}
