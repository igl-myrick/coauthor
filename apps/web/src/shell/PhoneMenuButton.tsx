import { Menu as MenuIcon } from 'lucide-react';
import { useContext } from 'react';
import { PhoneMenuContext } from './phone-menu-context';

/**
 * The button that opens the phone's navigation drawer. It renders nothing outside
 * `PhoneNavigation`, so a page can place it in its own top bar on every layout.
 */
export function PhoneMenuButton() {
  const menu = useContext(PhoneMenuContext);
  if (menu === null) return null;
  const { open, drawerId, toggle, setButton } = menu;
  return (
    <button
      ref={setButton}
      type="button"
      className="app-top-bar-button"
      aria-expanded={open}
      aria-controls={drawerId}
      onClick={toggle}
    >
      <MenuIcon size={18} strokeWidth={1.75} aria-hidden />
      <span className="sr-only">Open navigation</span>
    </button>
  );
}
