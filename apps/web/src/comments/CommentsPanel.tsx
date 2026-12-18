import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { usePreferences } from '../preferences-store';
import { useUiStore } from '../ui-store';
import type { ArrangedThreads } from './arrange-threads';
import { CommentThread } from './CommentThread';
import { OffPageThreads } from './OffPageThreads';
import type { ThreadsShared } from './thread-shared';
import './CommentsPanel.css';

/**
 * Threads in a side panel (desktop with less room, tablet) or a bottom sheet (phone), from the
 * header's Comments button (comments design, "Where threads show"). Three views (4.10f): Open, the
 * threads on the page in document order; Lost, detached then waiting threads; and Resolved, the
 * only place resolved threads show. Its top has the Show all threads switch. A sheet can instead
 * show one thread, with All comments for the rest. The sheet is a modal dialog, so nothing behind it can be reached; Escape and the backdrop
 * close it. Closing gives focus back to the Comments button.
 */
const VIEWS = [
  ['open', 'Open'],
  ['lost', 'Lost'],
  ['resolved', 'Resolved'],
] as const;

export function CommentsPanel({
  variant,
  arranged,
  composer,
  onClose,
  returnFocusTo,
  only = null,
  onShowAll = () => undefined,
  ...shared
}: {
  variant: 'panel' | 'sheet';
  arranged: ArrangedThreads;
  /** A new thread's composer, at the top of Open; null when none is open. */
  composer: ReactNode;
  onClose: () => void;
  returnFocusTo?: RefObject<HTMLElement | null>;
  /** On the sheet: show only this thread, with All comments for the rest. */
  only?: string | null;
  onShowAll?: () => void;
} & ThreadsShared) {
  const view = useUiStore((state) => state.comments.panelView);
  const setComments = useUiStore((state) => state.setComments);
  const showAll = usePreferences((state) => state.showAllThreads);
  const setShowAll = usePreferences((state) => state.setShowAllThreads);
  const switchId = useId();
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
  const thread =
    (kind: 'placed' | 'detached' | 'waiting' | 'resolved') =>
    (item: ArrangedThreads['open'][number]) => (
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
  const nothingOpen = composer === null && arranged.open.length === 0;
  const nothingLost = arranged.detached.length + arranged.waiting.length === 0;
  const single =
    only === null
      ? undefined
      : [...arranged.open, ...arranged.detached, ...arranged.waiting].find(({ id }) => id === only);

  const panel = (
    <aside className="comments-panel" data-variant={variant} aria-label="Comments">
      <div className="comments-panel-header">
        {single === undefined ? (
          <label className="comments-panel-setting" htmlFor={switchId}>
            <input
              id={switchId}
              type="checkbox"
              role="switch"
              checked={showAll}
              onChange={(event) => {
                setShowAll(event.target.checked);
              }}
            />
            Show all threads
          </label>
        ) : (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onShowAll}>
            All comments
          </button>
        )}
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
      {single === undefined && (
        <div className="btn-group joined comments-panel-views" role="group" aria-label="Show">
          {VIEWS.map(([name, label]) => (
            <button
              key={name}
              type="button"
              className="btn btn-secondary btn-sm"
              aria-pressed={view === name}
              onClick={() => {
                setComments({ panelView: name });
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="comments-panel-list">
        {single !== undefined ? (
          thread(
            arranged.open.includes(single)
              ? 'placed'
              : arranged.detached.includes(single)
                ? 'detached'
                : 'waiting',
          )(single)
        ) : view === 'open' ? (
          <>
            {composer}
            {arranged.open.map(thread('placed'))}
            {nothingOpen && <p className="comments-panel-empty">No open comments</p>}
          </>
        ) : view === 'lost' ? (
          <>
            <OffPageThreads arranged={arranged} {...common} />
            {nothingLost && <p className="comments-panel-empty">No lost comments</p>}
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
