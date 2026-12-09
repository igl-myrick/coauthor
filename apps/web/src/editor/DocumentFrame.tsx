import type { ReactNode } from 'react';
import { DocumentHeader } from './DocumentHeader';
// `.document-screen` and `.document-body` are the document screen's.
import './DocumentScreen.css';

/** The screen around a message (or nothing while loading), so phones keep their menu button. */
export function DocumentFrame({ children }: { children?: ReactNode }) {
  return (
    <div className="document-screen">
      <DocumentHeader>{null}</DocumentHeader>
      <div className="document-body">{children !== undefined && <p>{children}</p>}</div>
    </div>
  );
}
