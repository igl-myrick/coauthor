import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type Ref,
} from 'react';
import { useLayout } from './layout';

/** `element` when it can take focus back: still on the page, and more than the page itself. */
function focusable(element: Element | null): HTMLElement | null {
  return element instanceof HTMLElement && element.isConnected && element !== document.body
    ? element
    : null;
}

/**
 * A modal dialog: mounted to open and unmounted to close. It owns what every modal must get
 * right: focus going in, staying in, and going back; Escape; the backdrop; and dialogs inside it.
 *
 * It never closes itself: Escape and the backdrop ask through `onClose`, and its owner unmounts
 * it. When it goes, focus returns to `returnFocus` if given, else to what had it when it opened,
 * else to `fallbackFocus`. An owner that wants focus elsewhere calls `close()` on the element
 * first, then moves it.
 */
export function ModalDialog({
  ref,
  label,
  labelledBy,
  describedBy,
  role,
  className,
  onClose,
  backdropCloses = true,
  initialFocus,
  returnFocus,
  fallbackFocus,
  openerGoes,
  contentKey,
  children,
}: {
  ref?: Ref<HTMLDialogElement>;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  role?: 'alertdialog';
  className?: string;
  /** The user asked to close it, or the browser closed it. */
  onClose: () => void;
  /** False for one that needs a decision. */
  backdropCloses?: boolean;
  /** Takes focus on opening; the dialog itself does when there is none. */
  initialFocus?: (dialog: HTMLDialogElement) => HTMLElement | null;
  /** Takes focus on closing, whatever opened the dialog. */
  returnFocus?: () => HTMLElement | null;
  /** Takes focus on closing when what opened the dialog has gone. */
  fallbackFocus?: () => HTMLElement | null;
  /** What opened the dialog is still here but about to go: use the fallback. */
  openerGoes?: () => boolean;
  /** Changes when controls are swapped: one that had focus may have gone. */
  contentKey?: unknown;
  children: ReactNode;
}) {
  const phone = useLayout() === 'phone';
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOn = useRef<EventTarget | null>(null);
  const closing = useRef(false);
  useImperativeHandle(ref, () => dialogRef.current as HTMLDialogElement, []);

  // Read when it opens and closes, so the latest are used.
  const focusRef = useRef({ initialFocus, returnFocus, fallbackFocus, openerGoes });
  useLayoutEffect(() => {
    focusRef.current = { initialFocus, returnFocus, fallbackFocus, openerGoes };
  });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const opener = document.activeElement;
    closing.current = false;
    if (!dialog.open) dialog.showModal();
    (focusRef.current.initialFocus?.(dialog) ?? dialog).focus();
    return () => {
      const wasOpen = dialog.open;
      closing.current = true;
      // Closed before focus moves, dialogs inside it too: while one is an open modal, everything
      // under it is inert and can't take focus, and removing it would drop focus to the body.
      for (const nested of dialog.querySelectorAll('dialog')) nested.close();
      if (dialog.open) dialog.close();

      // Closed earlier, and focus has been moved since: it stays there.
      const active = focusable(document.activeElement);
      if (!wasOpen && active !== null && active !== opener && !dialog.contains(active)) return;
      const after = focusRef.current;
      const back = after.openerGoes?.() === true ? null : focusable(opener);
      (after.returnFocus?.() ?? back ?? after.fallbackFocus?.())?.focus();
    };
  }, []);

  useEffect(() => {
    if (focusable(document.activeElement) === null) dialogRef.current?.focus();
  }, [contentKey]);

  return (
    // The backdrop click is a pointer shortcut; Escape does the same.
    <dialog
      ref={dialogRef}
      className={className}
      role={role}
      // Focusable, so focus can stay in the dialog when a control in it goes or is disabled.
      tabIndex={-1}
      data-layout={phone ? 'phone' : 'wide'}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      // React dispatches events of what is inside through the component tree, a nested dialog's
      // own cancel and close too: each dialog handles its own, and they stop there.
      onCancel={(event) => {
        event.stopPropagation();
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        event.stopPropagation();
        // Not for the close above. Its event comes late, so the dialog may be open again (React's
        // strict mode unmounts and remounts it).
        if (event.target !== event.currentTarget || closing.current || event.currentTarget.open) {
          return;
        }
        onClose();
      }}
      onPointerDown={(event) => {
        pressedOn.current = event.target;
      }}
      // The content fills the dialog, so the dialog itself is the target only on its backdrop.
      // A press inside and a release outside, as when selecting text, doesn't close it.
      onClick={(event) => {
        event.stopPropagation();
        const backdrop = event.currentTarget;
        if (backdropCloses && event.target === backdrop && pressedOn.current === backdrop) {
          onClose();
        }
      }}
    >
      {children}
    </dialog>
  );
}
