import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useLayout } from './layout';
import './Menu.css';

export type MenuEntry =
  | {
      kind: 'item';
      label: string;
      onSelect: () => void;
      /** Shown and focusable, but not selectable (`aria-disabled`). */
      disabled?: boolean | undefined;
    }
  | { kind: 'radio'; label: string; checked: boolean; onSelect: () => void }
  /** Groups hold items or radios, not other groups. */
  | { kind: 'group'; label: string; entries: MenuEntry[] };

type Selectable = Exclude<MenuEntry, { kind: 'group' }>;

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
 * `PLY.md`). A popover above its button; a bottom sheet on phones (design system §4.5).
 *
 * The popover opens in the top layer (the Popover API, `popover="manual"`, so Escape and
 * outside clicks stay this component's), placed from its button's position. No ancestor can
 * clip it there: the collapsed rail scrolls on a short window (Rail.css), and a menu inside
 * it was cut to the rail's width. Without the API, `position: fixed` still places it,
 * outside every scroll container but the window.
 */
export function Menu({
  label,
  button,
  buttonLabel,
  buttonClassName,
  header,
  entries,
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
}) {
  const layout = useLayout();
  const menuId = useId();
  // The focused item's index while open; null while closed.
  const [active, setActive] = useState<number | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const items = selectables(entries);
  const open = active !== null;
  const variant = layout === 'phone' ? 'sheet' : 'popover';

  useEffect(() => {
    if (active !== null) itemRefs.current[active]?.focus();
  }, [active]);

  // Before paint, so the popover never shows at the window's corner first.
  useLayoutEffect(() => {
    const popover = popoverRef.current;
    if (!open || variant !== 'popover' || popover === null) return;
    const place = () => {
      const button = buttonRef.current?.getBoundingClientRect();
      if (button === undefined) return;
      popover.style.setProperty('--menu-left', `${button.left}px`);
      popover.style.setProperty('--menu-bottom', `${window.innerHeight - button.top}px`);
    };
    place();
    if (popover.hasAttribute('popover')) popover.showPopover();
    // Capture: the rail's own scrolling moves the button too.
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, variant]);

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
      return (
        <button
          key={`${entry.kind}:${entry.label}`}
          ref={(element) => {
            itemRefs.current[index] = element;
          }}
          type="button"
          className="menu-item"
          role={entry.kind === 'radio' ? 'menuitemradio' : 'menuitem'}
          aria-checked={entry.kind === 'radio' ? entry.checked : undefined}
          aria-disabled={entry.kind === 'item' && entry.disabled === true ? true : undefined}
          tabIndex={index === active ? 0 : -1}
          onClick={() => {
            select(entry);
          }}
          onKeyDown={(event) => {
            onItemKeyDown(event, index, entry);
          }}
        >
          {entry.label}
        </button>
      );
    });

  return (
    <div ref={wrapperRef} className="menu">
      <button
        ref={buttonRef}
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
          ref={popoverRef}
          className="menu-popover"
          data-variant={variant}
          popover={variant === 'popover' && supportsPopover() ? 'manual' : undefined}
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
