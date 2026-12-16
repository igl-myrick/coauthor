// The lists of documents (lists design, "The lists"): what each one holds, its order and its
// words. Trash holds trashed documents and every other list live ones; the query sees to that.

import type { Role, Timestamp } from '@coauthor/shared';
import type { DocumentRecord } from '@coauthor/sync';

/** How long Trash keeps a document: `purge_expired_trash`'s schedule in the database. */
export const TRASH_DAYS = 30;

export type ListName = 'all' | 'recent' | 'starred' | 'shared' | 'archived' | 'trash';

/** A document with what a list needs to decide whether it holds it. */
export type ListCandidate = {
  document: DocumentRecord;
  starred: boolean;
  archived: boolean;
  lastOpened: Timestamp | null;
  /** The role of the user's own live grant, or null. */
  ownRole: Role | null;
};

export type ListDefinition = {
  title: string;
  /** What the rows' time is. */
  timeLabel: 'Last edited' | 'Last opened' | 'Trashed';
  /** A line above the rows, while there are any. */
  note?: string;
  empty: { heading: string; line: string };
  holds: (candidate: ListCandidate) => boolean;
  /** Epoch milliseconds; lists sort by it, newest first. */
  sortKey: (candidate: ListCandidate) => number;
};

/** A document never edited on the server sorts by when it was created, so a new one comes first. */
const byLastEdited = ({ document }: ListCandidate): number =>
  Date.parse(document.contentEditedAt ?? document.createdAt);

export const DOCUMENT_LISTS: Record<ListName, ListDefinition> = {
  all: {
    title: 'All documents',
    timeLabel: 'Last edited',
    empty: {
      heading: 'Start your first document',
      line: 'Documents you create, and those shared with you, appear here.',
    },
    holds: ({ archived }) => !archived,
    sortKey: byLastEdited,
  },
  recent: {
    title: 'Recent',
    timeLabel: 'Last opened',
    empty: { heading: 'Nothing opened yet', line: 'Documents you open appear here.' },
    holds: ({ archived, lastOpened }) => !archived && lastOpened !== null,
    sortKey: ({ lastOpened }) => (lastOpened === null ? 0 : Date.parse(lastOpened)),
  },
  starred: {
    title: 'Starred',
    timeLabel: 'Last edited',
    empty: { heading: 'No starred documents', line: 'Star a document to find it here.' },
    holds: ({ archived, starred }) => !archived && starred,
    sortKey: byLastEdited,
  },
  shared: {
    title: 'Shared with you',
    timeLabel: 'Last edited',
    empty: {
      heading: 'Nothing shared with you',
      line: 'Documents others share with you appear here.',
    },
    holds: ({ archived, ownRole }) => !archived && ownRole !== null && ownRole !== 'owner',
    sortKey: byLastEdited,
  },
  archived: {
    title: 'Archived',
    timeLabel: 'Last edited',
    empty: { heading: 'Nothing archived', line: 'Documents you archive appear here.' },
    holds: ({ archived }) => archived,
    sortKey: byLastEdited,
  },
  trash: {
    title: 'Trash',
    timeLabel: 'Trashed',
    note: `Documents in Trash are deleted forever after ${TRASH_DAYS} days.`,
    empty: {
      heading: 'Nothing in Trash',
      line: `Documents you move to Trash appear here for ${TRASH_DAYS} days.`,
    },
    // Only the owner sees a document in Trash (spec §2).
    holds: ({ ownRole }) => ownRole === 'owner',
    sortKey: ({ document }) => (document.deletedAt === null ? 0 : Date.parse(document.deletedAt)),
  },
};
