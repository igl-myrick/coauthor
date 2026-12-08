import { useState, type ReactNode } from 'react';
import { createUiStore, UiStoreContext } from './ui-store';

// One store per provider, so each app instance (and each test) gets its own.
export function UiStoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createUiStore);
  return <UiStoreContext value={store}>{children}</UiStoreContext>;
}
