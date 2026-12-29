import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import { Link } from '@tanstack/react-router';
import { Trash2 } from 'lucide-react';
import { useKeyedLiveQuery } from '../data/use-keyed-live-query';
import { displayTitle } from '../documents/display-title';
import { useRefusedEdits } from '../rejected/use-rejected-changes';
import { personFor } from '../sharing/collaborators';
import { DocumentFrame } from './DocumentFrame';
import { FullPageState } from './FullPageState';

/**
 * What anyone but the owner sees of a document in Trash (Trash design, "The page for everyone
 * else"): who moved it there, when this device can name them, and whether changes of the user's
 * are set aside, which can't be saved until it is restored. The document's content stays on the
 * device, and the route shows it again once the row is live.
 */
export function TrashedPage({ db, document }: { db: LocalDatabase; document: DocumentRecord }) {
  const { deletedBy } = document;
  const person = useKeyedLiveQuery(
    deletedBy,
    async () => personFor(deletedBy === null ? undefined : await db.profiles.get(deletedBy)),
    [db],
  );
  const refused = useRefusedEdits(db, document.id);
  // Still looking them up: the page never changes under the reader.
  if (person === undefined || refused === undefined) return <DocumentFrame />;

  return (
    <FullPageState
      icon={<Trash2 size={32} strokeWidth={1.5} aria-hidden />}
      heading={
        person === null ? 'This document is in Trash' : `Moved to trash by ${person.displayName}`
      }
      line={`"${displayTitle(document.title)}" is in Trash. Only its owner can restore it.`}
      note={
        refused.some(({ copy }) => copy !== null)
          ? "You have unsaved changes to it on this device. If it's restored, you can save them as a new document."
          : undefined
      }
      action={
        <Link to="/" className="btn">
          Back to documents
        </Link>
      }
    />
  );
}
