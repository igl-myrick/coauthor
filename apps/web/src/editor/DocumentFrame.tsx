import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { DocumentHeader } from './DocumentHeader';
// `.document-screen` and `.document-body` are the document screen's.
import './DocumentScreen.css';

/**
 * The screen around a message (or nothing while loading), so phones keep their menu button.
 * When the message replaces an open document, focus went with the document, so the message
 * takes it, as `FullPageState`'s heading does; focus anywhere else is left alone.
 */
export function DocumentFrame({
  children,
  action,
}: {
  children?: ReactNode;
  /** Under the message: a way out. */
  action?: ReactNode;
}) {
  const messageRef = useRef<HTMLParagraphElement>(null);
  const hasMessage = children !== undefined;
  // As the message shows, not in an effect after it: focus is never on nothing in between.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (hasMessage && (active === null || active === document.body)) messageRef.current?.focus();
  }, [hasMessage]);

  return (
    <div className="document-screen">
      <DocumentHeader>{null}</DocumentHeader>
      <div className="document-body">
        {hasMessage && (
          <p ref={messageRef} tabIndex={-1} className="document-failure">
            {children}
          </p>
        )}
        {action !== undefined && <div className="document-frame-action">{action}</div>}
      </div>
    </div>
  );
}
