import type { ReactNode } from 'react';
import './StatusLine.css';

/**
 * Where the app says its state in words and an icon (design system §5). Always mounted, even
 * when empty, so a screen reader hears what appears in it. The rail's line says how syncing
 * stands (`SyncStatusLine`).
 */
export function StatusLine({ children }: { children?: ReactNode }) {
  return (
    <div role="status" className="status-line">
      {children}
    </div>
  );
}
