import { Link, useRouteContext } from '@tanstack/react-router';

/** Declining the link, or leaving a page that can do nothing more: the tab forgets it. */
export function ToDocuments() {
  const { waitingLink } = useRouteContext({ from: '__root__' });
  return (
    <p className="share-page-note">
      <Link
        to="/"
        onClick={(event) => {
          // Opened in another tab or window, this page stays, and so does its link.
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          waitingLink.clear();
        }}
      >
        Go to your documents
      </Link>
    </p>
  );
}
