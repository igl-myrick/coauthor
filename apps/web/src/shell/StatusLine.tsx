import type { ReactNode } from 'react';
import './StatusLine.css';

/**
 * Where the app says its state in words and an icon (design system §5). Always mounted, even
 * when empty, so a screen reader hears what appears in it. The rail's line holds the
 * sign-in-ended notice; task 5.2 adds synced, syncing, offline and pending changes.
 */
export function StatusLine({ children }: { children?: ReactNode }) {
  return (
    <div role="status" className="status-line">
      {children}
    </div>
  );
}
