import type { Uuid } from '@coauthor/shared';
import { setArchived, setStarred, type LocalDatabase } from '@coauthor/sync';
import { useState } from 'react';
import { displayTitle } from './display-title';
import type { DocumentListItem } from './document-list';
import type { ListName } from './document-lists';

export type RowAction = 'star' | 'unstar' | 'archive' | 'unarchive';

const ACTIONS: Record<
  RowAction,
  { write: (db: LocalDatabase, id: Uuid) => Promise<void>; done: string }
> = {
  star: { write: (db, id) => setStarred(db, id, true), done: 'Starred' },
  unstar: { write: (db, id) => setStarred(db, id, false), done: 'Unstarred' },
  archive: { write: (db, id) => setArchived(db, id, true), done: 'Archived' },
  unarchive: { write: (db, id) => setArchived(db, id, false), done: 'Unarchived' },
};

/** Whether the row leaves `list` once `action` is done. */
export function leavesList(list: ListName, action: RowAction): boolean {
  if (action === 'archive') return list !== 'archived';
  if (action === 'unarchive') return list === 'archived';
  return action === 'unstar' && list === 'starred';
}

/**
 * Stars and archives from a row's menu. The write goes to the local database, and the live
 * list follows; `announce` says it was done, and `failure` that it wasn't, until the next
 * action.
 */
export function useRowActions({
  db,
  list,
  announce,
  beforeLeaving,
}: {
  db: LocalDatabase;
  list: ListName;
  announce: (text: string) => void;
  /** Called before the write when the row will leave; returns a cancel for a failed write. */
  beforeLeaving: (id: Uuid) => () => void;
}): { run: (action: RowAction, item: DocumentListItem) => Promise<void>; failure: string | null } {
  const [failure, setFailure] = useState<string | null>(null);

  const run = async (action: RowAction, item: DocumentListItem) => {
    const { write, done } = ACTIONS[action];
    const title = displayTitle(item.title);
    setFailure(null);
    const stays = leavesList(list, action) ? beforeLeaving(item.id) : undefined;
    try {
      await write(db, item.id);
      announce(`${done} "${title}"`);
    } catch (error) {
      console.warn(`Couldn't ${action} a document`, error);
      stays?.();
      setFailure(`Couldn't ${action} "${title}". Try again.`);
    }
  };

  return { run, failure };
}
