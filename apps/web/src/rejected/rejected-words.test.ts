import { uuidv7, type RejectionReason } from '@coauthor/shared';
import type { RejectableOp, RejectedChange } from '@coauthor/sync';
import { expect, test } from 'vitest';
import { wordsFor } from './rejected-words';

const id = uuidv7();
const ben = uuidv7();
const AT = '2026-12-16T09:00:00.000Z';

function change<Op extends RejectableOp>(
  op: Op,
  payload: Extract<RejectedChange, { op: Op }>['payload'],
  reason: RejectionReason,
): RejectedChange {
  return {
    mutationId: uuidv7(),
    documentId: id,
    op,
    payload,
    reason,
    changedAt: AT,
  } as unknown as RejectedChange;
}

const rename = (reason: RejectionReason, title = 'Q4 plan') =>
  change('document.update', { id, patch: { title } }, reason);
const copies = (reason: RejectionReason) =>
  change('document.update', { id, patch: { allowCopies: false } }, reason);
const role = (reason: RejectionReason) =>
  change('grant.set', { id, resourceId: id, principalId: ben, role: 'commenter' }, reason);
const revoke = (reason: RejectionReason) =>
  change('grant.revoke', { resourceId: id, principalId: ben }, reason);
const transfer = (reason: RejectionReason) =>
  change('grant.transferOwnership', { resourceId: id, toPrincipalId: ben }, reason);
const leave = (reason: RejectionReason) => change('grant.leave', { resourceId: id }, reason);
const star = (starred: boolean, reason: RejectionReason = 'trashed') =>
  change('userState.set', { documentId: id, starred, starredChangedAt: AT }, reason);
const archive = (archived: boolean, reason: RejectionReason = 'trashed') =>
  change('userState.set', { documentId: id, archived, archivedChangedAt: AT }, reason);

test.each([
  [rename('trashed'), 'Couldn\'t rename this document to "Q4 plan".'],
  [rename('trashed', ''), 'Couldn\'t rename this document to "Untitled document".'],
  [copies('trashed'), "Couldn't change whether others can copy this document."],
  [change('document.trash', { id }, 'forbidden'), "Couldn't move this document to Trash."],
  [change('document.restore', { id }, 'forbidden'), "Couldn't restore this document."],
  [change('document.purge', { id }, 'forbidden'), "Couldn't delete this document forever."],
  [role('forbidden'), "Couldn't give Ben Ito the commenter role."],
  [revoke('forbidden'), "Couldn't revoke Ben Ito's access."],
  [transfer('forbidden'), "Couldn't make Ben Ito the owner."],
  [leave('owner_rule'), "Couldn't leave this document."],
  [star(true), "Couldn't star this document."],
  [star(false), "Couldn't unstar this document."],
  [archive(true), "Couldn't archive this document."],
  [archive(false), "Couldn't unarchive this document."],
])('what: %#, $1', (rejected, what) => {
  expect(wordsFor(rejected, 'Ben Ito', 'viewer').map((words) => words.what)).toEqual([what]);
});

test.each([
  ['star, forbidden', star(true, 'forbidden'), 'You no longer have access to it.'],
  ['archive, forbidden', archive(true, 'forbidden'), 'You no longer have access to it.'],
  ['copies, forbidden', copies('forbidden'), 'Only the owner can do that.'],
  ['role, forbidden', role('forbidden'), 'Only the owner can do that.'],
  [
    'trash, forbidden',
    change('document.trash', { id }, 'forbidden'),
    'Only the owner can do that.',
  ],
  ['role, trashed', role('trashed'), 'It was in Trash.'],
  ['leave, owner_rule', leave('owner_rule'), 'You own it. Make someone else the owner first.'],
  ['role, owner_rule', role('owner_rule'), 'They own this document.'],
  ['revoke, owner_rule', revoke('owner_rule'), 'They own this document.'],
  ['transfer, owner_rule', transfer('owner_rule'), 'Its owner had already changed.'],
  ['purge, invalid', change('document.purge', { id }, 'invalid'), 'It was no longer in Trash.'],
  ['transfer, invalid', transfer('invalid'), 'They no longer had access.'],
  ['role, invalid', role('invalid'), 'Their account no longer exists.'],
  ['rename, invalid', rename('invalid'), "The server didn't accept this change."],
  ['role, not_found', role('not_found'), "The server doesn't have this document."],
  ['rename, purged', rename('purged'), 'It was deleted forever.'],
])('why: %s', (_, rejected, why) => {
  expect(wordsFor(rejected, 'Ben Ito', 'viewer').map((words) => words.why)).toEqual([why]);
});

test.each([
  ['viewer', 'Your role was changed to viewer.'],
  ['commenter', 'Your role was changed to commenter.'],
  ['editor', "Your role didn't allow it at the time."],
  ['owner', "Your role didn't allow it at the time."],
  [null, "Your role didn't allow it at the time."],
] as const)('why: rename, forbidden, with the role now %s', (role, why) => {
  expect(wordsFor(rename('forbidden'), '', role).map((words) => words.why)).toEqual([why]);
});

test('a change that did two things says both', () => {
  const both = change(
    'document.update',
    { id, patch: { title: 'Q4 plan', allowCopies: false } },
    'forbidden',
  );
  expect(wordsFor(both, '', 'viewer')).toEqual([
    {
      what: 'Couldn\'t rename this document to "Q4 plan".',
      why: 'Your role was changed to viewer.',
    },
    {
      what: "Couldn't change whether others can copy this document.",
      why: 'Only the owner can do that.',
    },
  ]);
  const marks = change(
    'userState.set',
    { documentId: id, starred: true, starredChangedAt: AT, archived: true, archivedChangedAt: AT },
    'trashed',
  );
  expect(wordsFor(marks, '', 'viewer').map((words) => words.what)).toEqual([
    "Couldn't star this document.",
    "Couldn't archive this document.",
  ]);
});
