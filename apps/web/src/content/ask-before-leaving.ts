// The browser's own question before the tab closes or reloads, while that would lose edits (save
// again design, §2). Its words can't be changed.

import type { ContentManager } from './content-manager';

/**
 * Has the browser ask while a document has edits that are neither saved on the device nor on the
 * server. It asks only if the user has clicked or typed in the page, and Safari on iOS never does.
 * Returns what stops it.
 */
export function askBeforeLeaving(
  content: Pick<ContentManager, 'unsavedDocuments' | 'onUnsavedChange'>,
  page: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window,
): () => void {
  let asking = false;
  const ask = (event: Event) => {
    event.preventDefault();
    // Older browsers only ask if this is set. In all others it changes nothing.
    event.returnValue = true;
  };
  // Only while needed: with a listener, some browsers don't keep the page for the Back button.
  const setAsking = (needed: boolean) => {
    if (needed === asking) return;
    asking = needed;
    if (needed) page.addEventListener('beforeunload', ask);
    else page.removeEventListener('beforeunload', ask);
  };
  const update = () => {
    setAsking(content.unsavedDocuments().length > 0);
  };
  const unsubscribe = content.onUnsavedChange(update);
  update();
  return () => {
    unsubscribe();
    setAsking(false);
  };
}
