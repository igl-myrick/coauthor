// How roles read in the share dialog.

import type { Role } from '@coauthor/shared';
import type { SharedRole } from './AddPeople';

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  editor: 'Editor',
  commenter: 'Commenter',
  viewer: 'Viewer',
};

const WITH_ARTICLE: Record<SharedRole, string> = {
  editor: 'an editor',
  commenter: 'a commenter',
  viewer: 'a viewer',
};

/** `an editor`, `a commenter`, `a viewer`: for "{name} is now …". */
export function roleWithArticle(role: SharedRole): string {
  return WITH_ARTICLE[role];
}

/** The roles a collaborator can be given, in the order the role menus list them. */
export const SHARED_ROLE_OPTIONS: readonly { value: SharedRole; label: string }[] = [
  { value: 'editor', label: 'Editor' },
  { value: 'commenter', label: 'Commenter' },
  { value: 'viewer', label: 'Viewer' },
];
