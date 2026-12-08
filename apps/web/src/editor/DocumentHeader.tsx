import type { ReactNode } from 'react';
import { PhoneMenuButton } from '../shell/PhoneMenuButton';
import './DocumentHeader.css';

/**
 * The document's glass header (design system §4.4). On phones it is the screen's one top bar,
 * so it starts with the navigation menu button; elsewhere that button renders nothing.
 */
export function DocumentHeader({ children }: { children: ReactNode }) {
  return (
    <header className="document-header">
      <PhoneMenuButton />
      {children}
    </header>
  );
}
