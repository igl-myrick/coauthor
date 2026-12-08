import { createContext } from 'react';

/** What the phone's menu button needs from `PhoneNavigation`, wherever the button is drawn. */
export type PhoneMenu = {
  open: boolean;
  drawerId: string;
  toggle: () => void;
  /** A callback ref for the button: focus returns to it when the drawer closes with Escape. */
  setButton: (button: HTMLButtonElement | null) => void;
};

export const PhoneMenuContext = createContext<PhoneMenu | null>(null);
