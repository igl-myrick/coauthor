import type { Uuid } from '@coauthor/shared';
import {
  purgeDocument,
  restoreDocument,
  setArchived,
  setStarred,
  trashDocument,
  type LocalDatabase,
} from '@coauthor/sync';
import { useState } from 'react';
import type { ContentManager } from '../content/content-manager';
import { discardDocument } from '../rejected/discard';
import { displayTitle } from './display-title';
import type { DocumentListItem } from './document-list';
import type { ListName } from './document-lists';

export type RowAction =
  'star' | 'unstar' | 'archive' | 'unarchive' | 'trash' | 'restore' | 'purge' | 'discard';

/** The actions that ask first here. The "Not saved" dialog asks before a discard. */
export type ConfirmedAction = 'trash' | 'purge';

export function needsConfirmation(action: RowAction): action is ConfirmedAction {
  return action === 'trash' || action === 'purge';
}

type Content = Pick<ContentManager, 'discard'>;

type ActionDefinition = {
  /** False means nothing was done: nothing is said, and the row stays. */
  write: (db: LocalDatabase, id: Uuid, content: Content) => Promise<void | boolean>;
  /** What a screen reader hears. */
  done: (title: string) => string;
  /** What couldn't be done, after "Couldn't". */
  failed: (title: string) => string;
};

const ACTIONS: Record<RowAction, ActionDefinition> = {
  star: {
    write: (db, id) => setStarred(db, id, true),
    done: (title) => `Starred "${title}"`,
    failed: (title) => `star "${title}"`,
  },
  unstar: {
    write: (db, id) => setStarred(db, id, false),
    done: (title) => `Unstarred "${title}"`,
    failed: (title) => `unstar "${title}"`,
  },
  archive: {
    write: (db, id) => setArchived(db, id, true),
    done: (title) => `Archived "${title}"`,
    failed: (title) => `archive "${title}"`,
  },
  unarchive: {
    write: (db, id) => setArchived(db, id, false),
    done: (title) => `Unarchived "${title}"`,
    failed: (title) => `unarchive "${title}"`,
  },
  trash: {
    write: (db, id) => trashDocument(db, id),
    done: (title) => `Moved "${title}" to Trash`,
    failed: (title) => `move "${title}" to Trash`,
  },
  restore: {
    write: (db, id) => restoreDocument(db, id),
    done: (title) => `Restored "${title}"`,
    failed: (title) => `restore "${title}"`,
  },
  purge: {
    // Closed first: a document just left can stay open in the background, sending its last
    // edits, and its content must not be attached while it is cleared (as leaving does).
    write: (db, id, content) => {
      content.discard(id);
      return purgeDocument(db, id);
    },
    done: (title) => `Deleted "${title}" forever`,
    failed: (title) => `delete "${title}"`,
  },
  discard: {
    write: (db, id, content) => discardDocument(db, content, id),
    done: (title) => `Discarded "${title}"`,
    failed: (title) => `discard "${title}"`,
  },
};

/** Whether the row leaves `list` once `action` is done. */
export function leavesList(list: ListName, action: RowAction): boolean {
  if (action === 'archive') return list !== 'archived';
  if (action === 'unarchive') return list === 'archived';
  if (action === 'star' || action === 'unstar') return action === 'unstar' && list === 'starred';
  return true;
}

/**
 * Runs what a row's menu offers, once confirmed where it needs to be. The write goes to the
 * local database, and the live list follows; `announce` says it was done, and `failure` that it
 * wasn't, until the next action.
 */
export function useRowActions({
  db,
  content,
  list,
  announce,
  beforeLeaving,
}: {
  db: LocalDatabase;
  content: Content;
  list: ListName;
  announce: (text: string) => void;
  /** Called before the write when the row will leave; returns a cancel for a failed write. */
  beforeLeaving: (id: Uuid) => () => void;
}): { run: (action: RowAction, item: DocumentListItem) => Promise<void>; failure: string | null } {
  const [failure, setFailure] = useState<string | null>(null);

  const run = async (action: RowAction, item: DocumentListItem) => {
    const { write, done, failed } = ACTIONS[action];
    const title = displayTitle(item.title);
    setFailure(null);
    const stays = leavesList(list, action) ? beforeLeaving(item.id) : undefined;
    try {
      if ((await write(db, item.id, content)) === false) stays?.();
      else announce(done(title));
    } catch (error) {
      console.warn(`Couldn't ${action} a document`, error);
      stays?.();
      setFailure(`Couldn't ${failed(title)}. Try again.`);
    }
  };

  return { run, failure };
}
