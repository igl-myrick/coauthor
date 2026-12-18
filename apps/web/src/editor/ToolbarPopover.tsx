import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { fitLeft } from '../shell/fit-left';
import { useLayout } from '../shell/layout';
import '../shell/Menu.css'; // .menu-backdrop
import './ToolbarPopover.css';

/** Whether the browser has the Popover API (jsdom and older browsers don't; see Menu.tsx). */
const supportsPopover = (): boolean => typeof HTMLElement.prototype.showPopover === 'function';

/**
 * Whether the panel's color field has focus. The browser's color picker can then send its closing
 * click to the page before the field's change event; closing now would drop the chosen color.
 */
function choosingColor(panel: HTMLElement | null): boolean {
  const active = document.activeElement;
  return (
    active instanceof HTMLInputElement &&
    active.type === 'color' &&
    panel?.contains(active) === true
  );
}

/**
 * A non-modal panel under a toolbar button: the color pickers and the link field. Like
 * `Menu`'s popover it opens in the top layer, placed from its anchor, so no ancestor clips
 * it; on phones it is a bottom sheet (design system §4.5). Rendered only while open.
 * Escape or a pointer down outside both the panel and its anchor dismisses it. The sheet has a
 * backdrop instead, as `Menu`'s does: a tap on it dismisses the sheet without reaching what is
 * underneath. Escape and the backdrop also move focus back: to the anchor, or wherever
 * `returnFocus` says. Focus leaving the panel for the page (Tab, Shift+Tab) dismisses it and
 * goes on where it went; focus going nowhere (the browser's color picker, another window) doesn't.
 */
export function ToolbarPopover({
  anchorRef,
  label,
  onDismiss,
  returnFocus,
  children,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  label: string;
  onDismiss: () => void;
  /** Where Escape and the backdrop send focus (default: the anchor). */
  returnFocus?: () => void;
  children: ReactNode;
}) {
  const layout = useLayout();
  const variant = layout === 'phone' ? 'sheet' : 'popover';
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  // Whether the press on the backdrop may be the one that closes the browser's color picker.
  const closesColorPicker = useRef(false);
  // The latest callback, for listeners added once.
  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  // Before paint, and before the placing below, which measures the panel. The backdrop first, so
  // it is under. Only what is hidden is shown, since showing twice is an error.
  useLayoutEffect(() => {
    for (const element of [backdropRef.current, panelRef.current]) {
      if (element?.hasAttribute('popover') === true && !element.matches(':popover-open')) {
        element.showPopover();
      }
    }
  }, []);

  // Before paint, so the panel never shows at the window's corner first.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (variant !== 'popover' || panel === null) return;
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      if (anchor === undefined) return;
      panel.style.setProperty('--popover-left', `${fitLeft(anchor.left, panel.offsetWidth)}px`);
      panel.style.setProperty('--popover-top', `${anchor.bottom}px`);
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef, variant]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      // The backdrop dismisses on the click: gone at the press, it would let the click through.
      if (backdropRef.current === target) return;
      if (choosingColor(panelRef.current)) return;
      onDismissRef.current();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [anchorRef]);

  const dismissAndReturnFocus = () => {
    onDismiss();
    if (returnFocus === undefined) anchorRef.current?.focus();
    else returnFocus();
  };

  return (
    <>
      <div
        ref={backdropRef}
        className="menu-backdrop"
        aria-hidden="true"
        // Always rendered: shown later, when a tablet turns into a phone's width, it would
        // cover the panel.
        hidden={variant !== 'sheet'}
        popover={supportsPopover() ? 'manual' : undefined}
        onPointerDown={() => {
          closesColorPicker.current = choosingColor(panelRef.current);
        }}
        onMouseDown={(event) => {
          // Focus stays in the panel until the click, except in the color field: leaving it
          // lets the next tap dismiss the sheet.
          if (!closesColorPicker.current) event.preventDefault();
        }}
        onClick={() => {
          if (!closesColorPicker.current) dismissAndReturnFocus();
        }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-label={label}
        className="toolbar-popover"
        data-variant={variant}
        popover={supportsPopover() ? 'manual' : undefined}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (next === null || panelRef.current?.contains(next) === true) return;
          onDismiss();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          dismissAndReturnFocus();
        }}
      >
        {children}
      </div>
    </>
  );
}
