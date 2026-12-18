import type { Uuid } from '@coauthor/shared';
import type * as Y from 'yjs';
import type { AvatarPerson } from '../people/Avatar';
import type { CommentRights } from './comment-rights';

/** What every list of threads (margin, panel, sheet) passes on to each thread. */
export type ThreadsShared = {
  people: ReadonlyMap<string, AvatarPerson | null>;
  rights: CommentRights;
  comments: Y.Doc;
  userId: Uuid;
  /** The selected thread's ID (`?comment=`), or null. */
  selected: string | null;
  onSelect: (threadId: string) => void;
  /** Back to the text, as Escape in a thread asks. */
  onLeave: () => void;
  announce: (text: string) => void;
};
