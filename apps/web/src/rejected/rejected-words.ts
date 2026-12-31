// How a rejected change reads: what didn't save, and why (rejected changes design, "Words").

import type { RejectionReason, Role } from '@coauthor/shared';
import type { RejectedChange } from '@coauthor/sync';
import { displayTitle } from '../documents/display-title';

export type RejectedWords = {
  /** The change that wasn't saved. */
  what: string;
  why: string;
};

/**
 * One per thing the change did: an update can set the title and whether others may copy.
 * `name` is the person a grant change is about; other changes ignore it. `role` is the user's own
 * now, which only a refused rename is about.
 */
export function wordsFor(change: RejectedChange, name: string, role: Role | null): RejectedWords[] {
  const { reason } = change;
  const words = (what: string, special: Partial<Record<RejectionReason, string>> = {}) => ({
    what,
    why: special[reason] ?? REASONS[reason],
  });

  switch (change.op) {
    case 'document.update': {
      const { title, allowCopies } = change.payload.patch;
      return [
        ...(title === undefined
          ? []
          : [
              words(`Couldn't rename this document to "${displayTitle(title)}".`, {
                forbidden: whyNoRename(role),
              }),
            ]),
        ...(allowCopies === undefined
          ? []
          : [words("Couldn't change whether others can copy this document.")]),
      ];
    }
    case 'document.trash':
      return [words("Couldn't move this document to Trash.")];
    case 'document.restore':
      return [words("Couldn't restore this document.")];
    case 'document.purge':
      return [
        words("Couldn't delete this document forever.", { invalid: 'It was no longer in Trash.' }),
      ];
    case 'grant.set':
      return [
        words(`Couldn't give ${name} the ${change.payload.role} role.`, {
          owner_rule: 'They own this document.',
          invalid: 'Their account no longer exists.',
        }),
      ];
    case 'grant.revoke':
      return [
        words(`Couldn't revoke ${name}'s access.`, { owner_rule: 'They own this document.' }),
      ];
    case 'grant.transferOwnership':
      return [words(`Couldn't make ${name} the owner.`, { invalid: 'They no longer had access.' })];
    case 'grant.leave':
      return [
        words("Couldn't leave this document.", {
          owner_rule: 'You own it. Make someone else the owner first.',
        }),
      ];
    case 'userState.set': {
      const { starred, archived } = change.payload;
      const forbidden = 'You no longer have access to it.';
      return [
        ...(starred === undefined
          ? []
          : [words(`Couldn't ${starred ? 'star' : 'unstar'} this document.`, { forbidden })]),
        ...(archived === undefined
          ? []
          : [
              words(`Couldn't ${archived ? 'archive' : 'unarchive'} this document.`, { forbidden }),
            ]),
      ];
    }
  }
}

/** The role may have been raised again since the server refused the rename. */
function whyNoRename(role: Role | null): string {
  return role === 'viewer' || role === 'commenter'
    ? `Your role was changed to ${role}.`
    : "Your role didn't allow it at the time.";
}

/** What each reason says, where the change has no words of its own for it. */
const REASONS: Record<RejectionReason, string> = {
  forbidden: 'Only the owner can do that.',
  trashed: 'It was in Trash.',
  owner_rule: 'Its owner had already changed.',
  invalid: "The server didn't accept this change.",
  not_found: "The server doesn't have this document.",
  purged: 'It was deleted forever.',
};
