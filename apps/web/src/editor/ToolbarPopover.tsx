import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { fitLeft } from '../shell/fit-left';
import { useLayout } from '../shell/layout';
import './ToolbarPopover.css';

/** Whether the browser has the Popover API (jsdom and older browsers don't; see Menu.tsx). */
const supportsPopover = (): boolean => typeof HTMLElement.prototype.showPopover === 'function';

/**
 * A non-modal panel under a toolbar button: the color pickers and the link field. Like
 * `Menu`'s popover it opens in the top layer, placed from its anchor, so no ancestor clips
 * it; on phones it is a bottom sheet (design system §4.5). Rendered only while open.
 * Escape or a pointer down outside both the panel and its anchor dismisses it. Escape also
 * moves focus back: to the anchor, or wherever `returnFocus` says.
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
  /** Where Escape sends focus (default: the anchor). */
  returnFocus?: () => void;
  children: ReactNode;
}) {
  const layout = useLayout();
  const variant = layout === 'phone' ? 'sheet' : 'popover';
  const panelRef = useRef<HTMLDivElement>(null);
  // The latest callback, for listeners added once.
  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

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
    // Shown first, so place() can measure its width.
    if (panel.hasAttribute('popover')) panel.showPopover();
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
      // The browser's color picker can send its closing click to the page before the field's
      // change event; closing now would drop the chosen color.
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement &&
        active.type === 'color' &&
        panelRef.current?.contains(active)
      ) {
        return;
      }
      onDismissRef.current();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [anchorRef]);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={label}
      className="toolbar-popover"
      data-variant={variant}
      popover={variant === 'popover' && supportsPopover() ? 'manual' : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onDismissRef.current();
        if (returnFocus === undefined) anchorRef.current?.focus();
        else returnFocus();
      }}
    >
      {children}
    </div>
  );
}
