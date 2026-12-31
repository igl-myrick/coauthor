import { Link } from '@tanstack/react-router';

/** The way out of a page that stands in for a document. */
export function BackToDocuments() {
  return (
    <Link to="/" className="btn">
      Back to documents
    </Link>
  );
}
