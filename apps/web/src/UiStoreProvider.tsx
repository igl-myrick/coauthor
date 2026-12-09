import { useState, type ReactNode } from 'react';
import { createUiStore, UiStoreContext, type UiStore } from './ui-store';

// One store per provider, so each app instance (and each test) gets its own. Tests may pass
// the store to drive it from outside.
export function UiStoreProvider({ store, children }: { store?: UiStore; children: ReactNode }) {
  const [own] = useState(() => store ?? createUiStore());
  return <UiStoreContext value={own}>{children}</UiStoreContext>;
}
