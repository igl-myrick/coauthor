import type { ReactNode } from 'react';

/** Toolbar controls that belong together, joined into one block. */
export function ToolbarGroup({ children }: { children: ReactNode }) {
  return <div className="btn-group joined toolbar-group">{children}</div>;
}
