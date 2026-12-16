import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import { Link } from '@tanstack/react-router';
import { Trash2 } from 'lucide-react';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';
import { displayTitle } from '../documents/display-title';
import { personFor } from '../sharing/collaborators';
import { DocumentFrame } from './DocumentFrame';
import { FullPageState } from './FullPageState';

/**
 * What anyone but the owner sees of a document in Trash (Trash design, "The page for everyone
 * else"): who moved it there, when this device can name them. The document's content stays on
 * the device, and the route shows it again once the row is live.
 */
export function TrashedPage({ db, document }: { db: LocalDatabase; document: DocumentRecord }) {
  const { deletedBy } = document;
  const person = useKeyedLiveQuery(
    deletedBy,
    async () => personFor(deletedBy === null ? undefined : await db.profiles.get(deletedBy)),
    [db],
  );
  // Still looking them up: the heading never changes under the reader.
  if (person === undefined) return <DocumentFrame />;

  return (
    <FullPageState
      icon={<Trash2 size={32} strokeWidth={1.5} aria-hidden />}
      heading={
        person === null ? 'This document is in Trash' : `Moved to trash by ${person.displayName}`
      }
      line={`"${displayTitle(document.title)}" is in Trash. Only its owner can restore it.`}
      action={
        <Link to="/" className="btn">
          Back to documents
        </Link>
      }
    />
  );
}
