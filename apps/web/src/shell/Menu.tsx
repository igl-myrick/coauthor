import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { assignRef } from './assign-ref';
import { fitLeft } from './fit-left';
import { useLayout } from './layout';
import './Menu.css';

export type MenuEntry =
  | {
      kind: 'item';
      label: string;
      onSelect: () => void;
      /** Shown and focusable, but not selectable (`aria-disabled`). */
      disabled?: boolean | undefined;
      /** A second line under the label, read as its description (why it is disabled, say). */
      hint?: string | undefined;
      /** `danger` for an action that takes something away (Revoke access). */
      tone?: 'danger' | undefined;
    }
  | { kind: 'radio'; label: string; checked: boolean; onSelect: () => void }
  /** On or off on its own (`menuitemcheckbox`), as the formatting toolbar's "More" uses. */
  | { kind: 'checkbox'; label: string; checked: boolean; onSelect: () => void }
  /** Groups hold items, radios or checkboxes, not other groups. */
  | { kind: 'group'; label: string; entries: MenuEntry[] };

/** Room a popover keeps free beside its button and at the window's edge, in px. */
const PLACEMENT_GAPS = 16;

type Selectable = Exclude<MenuEntry, { kind: 'group' }>;

const ROLES = { item: 'menuitem', radio: 'menuitemradio', checkbox: 'menuitemcheckbox' } as const;

/**
 * Whether the browser has the Popover API. jsdom and older browsers don't (TypeScript's DOM
 * types assume it); there the popover gets no `popover` attribute, which they would hide.
 */
const supportsPopover = (): boolean => typeof HTMLElement.prototype.showPopover === 'function';

function selectables(entries: MenuEntry[]): Selectable[] {
  return entries.flatMap((entry) =>
    entry.kind === 'group' ? selectables(entry.entries) : [entry],
  );
}

/**
 * A menu button and its menu (the WAI-ARIA menu button pattern, with roving focus as in
 * `PLY.md`). A popover above its button, or below it with `placement="below"` (the formatting
 * toolbar, under the document header), or with `placement="auto"` (list rows) below it when it
 * fits there, else on the side with more room; a bottom sheet on phones (design system §4.5).
 *
 * Both open in the top layer (the Popover API, `popover="manual"`, so Escape and
 * outside clicks stay this component's), placed from its button's position. No ancestor can
 * clip it there: the collapsed rail scrolls on a short window (Rail.css), and a menu inside
 * it was cut to the rail's width. Nothing paints over it either: the sheet's backdrop
 * covers the phone's top bar, even from inside a list row. The backdrop is an element of its own,
 * so a tap on it closes the menu without reaching what is underneath. Without the API,
 * `position: fixed` still places both, outside every scroll container but the window.
 */
export function Menu({
  label,
  button,
  buttonLabel,
  buttonClassName,
  header,
  entries,
  placement = 'above',
  buttonRef: externalButtonRef,
  buttonTabIndex,
  buttonTitle,
  buttonDisabled = false,
}: {
  /** The menu's and the button's accessible name. */
  label: string;
  /** The button's visible content. */
  button: ReactNode;
  /** The button's accessible name when it must say more than the menu's (default: `label`). */
  buttonLabel?: string;
  buttonClassName?: string;
  /** Shown above the items, outside `role="menu"`. */
  header?: ReactNode;
  entries: MenuEntry[];
  /** Where the popover opens; on phones it is a bottom sheet either way. */
  placement?: 'above' | 'below' | 'auto';
  /** Also given the button, so a toolbar can move focus to it. */
  buttonRef?: Ref<HTMLButtonElement>;
  /** The button's `tabIndex`, for a toolbar's roving focus. */
  buttonTabIndex?: number;
  /** A tooltip for an icon-only button, in the same words as its name (design system §3.7). */
  buttonTitle?: string;
  /** Disables the button; an open menu closes. */
  buttonDisabled?: boolean;
}) {
  const layout = useLayout();
  const menuId = useId();
  // The focused item's index while open; null while closed.
  const [active, setActive] = useState<number | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const items = selectables(entries);
  const open = active !== null;
  const variant = layout === 'phone' ? 'sheet' : 'popover';
  const setButton = useCallback(
    (element: HTMLButtonElement | null) => {
      buttonRef.current = element;
      assignRef(externalButtonRef, element);
    },
    [externalButtonRef],
  );

  useEffect(() => {
    if (active !== null) itemRefs.current[active]?.focus();
  }, [active]);

  // Disabled while open (the share dialog's Add, when its results go stale): it closes, and
  // stays closed when the button is enabled again. Set during render, React's pattern for
  // state that follows a prop.
  if (buttonDisabled && active !== null) setActive(null);

  // Before paint, and before the placing below, which measures it. On every render while open:
  // when a list moves the menu's row, the browser hides its popovers and focus is lost. Only
  // what is hidden is shown, since showing twice is an error. The backdrop first, so it is under.
  useLayoutEffect(() => {
    if (active === null) return;
    const hidden = [backdropRef.current, popoverRef.current].filter(
      (element) => element?.hasAttribute('popover') === true && !element.matches(':popover-open'),
    );
    for (const element of hidden) element?.showPopover();
    if (hidden.includes(popoverRef.current)) itemRefs.current[active]?.focus();
  });

  // Before paint, so the popover never shows at the window's corner first. On every render too:
  // the button may have moved with its row.
  useLayoutEffect(() => {
    const popover = popoverRef.current;
    if (!open || variant !== 'popover' || popover === null) return;
    const place = () => {
      const button = buttonRef.current?.getBoundingClientRect();
      if (button === undefined) return;
      // Kept inside the window: the toolbar's "More" sits near its right edge.
      popover.style.setProperty('--menu-left', `${fitLeft(button.left, popover.offsetWidth)}px`);
      const roomBelow = window.innerHeight - button.bottom;
      const fitsBelow = popover.scrollHeight + PLACEMENT_GAPS <= roomBelow;
      const auto = fitsBelow || roomBelow >= button.top ? 'below' : 'above';
      const side = placement === 'auto' ? auto : placement;
      popover.dataset.placement = side;
      if (side === 'below') popover.style.setProperty('--menu-top', `${button.bottom}px`);
      else popover.style.setProperty('--menu-bottom', `${window.innerHeight - button.top}px`);
    };
    place();
    // Capture: the rail's own scrolling moves the button too.
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && wrapperRef.current?.contains(event.target)) return;
      setActive(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  const focusAt = (index: number) => {
    setActive(items.length === 0 ? -1 : (index + items.length) % items.length);
  };

  const close = (returnFocus: boolean) => {
    setActive(null);
    if (returnFocus) buttonRef.current?.focus();
  };

  const select = (entry: Selectable) => {
    if (entry.kind === 'item' && entry.disabled === true) return;
    close(true);
    entry.onSelect();
  };

  const onButtonKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      focusAt(0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusAt(items.length - 1);
    }
  };

  const onItemKeyDown = (event: KeyboardEvent, index: number, entry: Selectable) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusAt(index + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusAt(index - 1);
        break;
      case 'Home':
        event.preventDefault();
        focusAt(0);
        break;
      case 'End':
        event.preventDefault();
        focusAt(items.length - 1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        select(entry);
        break;
      case 'Escape':
        event.preventDefault();
        close(true);
        break;
      case 'Tab':
        // Focus moves on as usual; the menu only closes.
        close(false);
        break;
    }
  };

  let position = 0;
  const renderEntries = (list: MenuEntry[]): ReactNode =>
    list.map((entry) => {
      if (entry.kind === 'group') {
        return (
          <div key={`group:${entry.label}`} role="group" aria-label={entry.label}>
            <p className="menu-group-label" aria-hidden="true">
              {entry.label}
            </p>
            {renderEntries(entry.entries)}
          </div>
        );
      }
      const index = position++;
      const hint = entry.kind === 'item' ? entry.hint : undefined;
      const hintId = hint === undefined ? undefined : `${menuId}-hint-${String(index)}`;
      return (
        <button
          key={`${entry.kind}:${entry.label}`}
          ref={(element) => {
            itemRefs.current[index] = element;
          }}
          type="button"
          className="menu-item"
          role={ROLES[entry.kind]}
          aria-checked={entry.kind === 'item' ? undefined : entry.checked}
          aria-disabled={entry.kind === 'item' && entry.disabled === true ? true : undefined}
          data-tone={entry.kind === 'item' ? entry.tone : undefined}
          aria-describedby={hintId}
          tabIndex={index === active ? 0 : -1}
          onClick={() => {
            select(entry);
          }}
          onKeyDown={(event) => {
            onItemKeyDown(event, index, entry);
          }}
        >
          {hint === undefined ? (
            entry.label
          ) : (
            <span className="menu-item-text">
              <span>{entry.label}</span>
              {/* Hidden from the name; read through aria-describedby. */}
              <span id={hintId} className="menu-hint" aria-hidden="true">
                {hint}
              </span>
            </span>
          )}
        </button>
      );
    });

  return (
    <div ref={wrapperRef} className="menu">
      <button
        ref={setButton}
        tabIndex={buttonTabIndex}
        title={buttonTitle}
        disabled={buttonDisabled}
        type="button"
        className={buttonClassName}
        aria-label={buttonLabel ?? label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          if (open) close(false);
          else focusAt(0);
        }}
        onKeyDown={onButtonKeyDown}
        onKeyUp={(event) => {
          // Choosing with Space moves focus here before the keyup, and Firefox would then
          // click this button and reopen the menu.
          if (event.key === ' ') event.preventDefault();
        }}
      >
        {button}
      </button>
      {open && (
        <div
          ref={backdropRef}
          className="menu-backdrop"
          aria-hidden="true"
          // Rendered off phones too: shown later, when a tablet turns into a phone's width, it
          // would cover the menu.
          hidden={variant !== 'sheet'}
          popover={supportsPopover() ? 'manual' : undefined}
          // Focus stays in the menu until the click closes it.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            close(true);
          }}
        />
      )}
      {open && (
        <div
          ref={popoverRef}
          className="menu-popover"
          data-variant={variant}
          // 'auto' is settled when the popover is placed, above.
          data-placement={placement === 'auto' ? undefined : placement}
          popover={supportsPopover() ? 'manual' : undefined}
        >
          {header}
          <div id={menuId} role="menu" aria-label={label}>
            {renderEntries(entries)}
          </div>
        </div>
      )}
    </div>
  );
}
