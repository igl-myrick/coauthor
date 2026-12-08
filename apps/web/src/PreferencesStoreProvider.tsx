import { useState, type ReactNode } from 'react';
import { createPreferencesStore, PreferencesStoreContext } from './preferences-store';

export function PreferencesStoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createPreferencesStore);
  return <PreferencesStoreContext value={store}>{children}</PreferencesStoreContext>;
}
