import { useLocation, useMatches } from '@tanstack/react-router';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { PhoneMenuButton } from './PhoneMenuButton';
import { PhoneMenuContext, type PhoneMenu } from './phone-menu-context';
import { Rail } from './Rail';

/**
 * The page (`children`) in every layout, and on a phone the top bar and the drawer it opens.
 * It stays mounted when the layout changes, with the page in the same place, so crossing the
 * phone width (rotating a phone) never remounts the routed screen. Off a phone it adds only
 * the page's wrapper, and `PhoneMenuButton` renders nothing.
 *
 * While the drawer is open, the top bar and the page are inert, so focus and a screen reader
 * stay in the drawer. A route with `staticData.ownTopBar` draws its own top bar instead, with
 * `PhoneMenuButton`.
 */
export function PhoneNavigation({
  phone,
  account,
  importDocument,
  children,
}: {
  /** The phone layout: the top bar and the drawer show. */
  phone: boolean;
  account: ReactNode;
  /** Import, in the drawer. */
  importDocument?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Leaving the phone width closes the drawer; it stays closed on coming back. Adjusted
  // while rendering (React's pattern for state derived from a changing prop).
  if (!phone && open) setOpen(false);
  // So does going to another page by anything but a link: an import opens its document.
  const pathname = useLocation({ select: (location) => location.pathname });
  const [shownPath, setShownPath] = useState(pathname);
  if (pathname !== shownPath) {
    setShownPath(pathname);
    setOpen(false);
  }
  const drawerId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const setButton = useCallback((button: HTMLButtonElement | null) => {
    buttonRef.current = button;
  }, []);
  const ownTopBar = useMatches({
    select: (matches) => matches.some((match) => match.staticData.ownTopBar === true),
  });

  // Set by a close that gives focus back to the menu button. The effect moves it once the
  // close has rendered: until then the page is still inert and can't take focus.
  const returnFocus = useRef(false);

  useEffect(() => {
    if (open) {
      drawerRef.current?.querySelector<HTMLElement>('a[href]')?.focus();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      buttonRef.current?.focus();
    }
  }, [open]);

  // Escape and the backdrop give focus back to the menu button; following a link doesn't,
  // so focus can move to the new page.
  const close = (giveFocusBack: boolean) => {
    returnFocus.current = giveFocusBack;
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    // A menu inside the drawer closes first.
    if (event.defaultPrevented) return;
    event.preventDefault();
    close(true);
  };

  const menu: PhoneMenu | null = phone
    ? {
        open,
        drawerId,
        toggle: () => {
          setOpen(!open);
        },
        setButton,
      }
    : null;

  return (
    <PhoneMenuContext value={menu}>
      <div className="app-page" inert={open}>
        {phone && !ownTopBar && (
          <header className="app-top-bar">
            <PhoneMenuButton />
            <p className="app-top-bar-brand">coauthor</p>
          </header>
        )}
        {children}
      </div>
      {open && (
        <>
          <button
            type="button"
            className="app-drawer-backdrop"
            aria-label="Close navigation"
            tabIndex={-1}
            onClick={() => {
              close(true);
            }}
          />
          <div ref={drawerRef} id={drawerId} className="app-drawer" onKeyDown={onKeyDown}>
            <Rail
              collapsed={false}
              onNavigate={() => {
                close(false);
              }}
              importDocument={importDocument}
              account={account}
            />
          </div>
        </>
      )}
    </PhoneMenuContext>
  );
}
