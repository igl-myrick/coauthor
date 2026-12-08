import { Menu as MenuIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Rail } from './Rail';

/**
 * The phone's top bar and the drawer it opens, around the page (`children`). While the drawer
 * is open, the top bar and the page are inert, so focus and a screen reader stay in the drawer.
 */
export function PhoneNavigation({
  account,
  children,
}: {
  account: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) drawerRef.current?.querySelector<HTMLElement>('a[href]')?.focus();
  }, [open]);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    // A menu inside the drawer closes first.
    if (event.defaultPrevented) return;
    event.preventDefault();
    close(true);
  };

  return (
    <>
      <div className="app-phone-page" inert={open}>
        <header className="app-top-bar">
          <button
            ref={buttonRef}
            type="button"
            className="app-top-bar-button"
            aria-expanded={open}
            aria-controls={drawerId}
            onClick={() => {
              setOpen(!open);
            }}
          >
            <MenuIcon size={18} strokeWidth={1.75} aria-hidden />
            <span className="sr-only">Open navigation</span>
          </button>
          <p className="app-top-bar-brand">coauthor</p>
        </header>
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
              close(false);
            }}
          />
          <div ref={drawerRef} id={drawerId} className="app-drawer" onKeyDown={onKeyDown}>
            <Rail
              collapsed={false}
              onNavigate={() => {
                close(false);
              }}
              account={account}
            />
          </div>
        </>
      )}
    </>
  );
}
