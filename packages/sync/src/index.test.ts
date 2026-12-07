import { describe, expect, it } from 'vitest';
import * as sync from './index';

const FUNCTIONS = [
  'createDocument',
  'renameDocument',
  'setAllowCopies',
  'trashDocument',
  'restoreDocument',
  'purgeDocument',
  'shareDocument',
  'revokeAccess',
  'leaveDocument',
  'transferOwnership',
  'setStarred',
  'setArchived',
  'recordOpened',
  'NotSignedInError',
  'DocumentNotFoundError',
];

const INTERNAL = [
  'enqueue',
  'signIn',
  'seedDocument',
  'outboxEntries',
  'removeDocumentLocally',
  'removalTables',
  'loadDocument',
  'currentUserId',
  'pending',
];

describe('@coauthor/sync', () => {
  it('exports the repository functions and nothing internal', () => {
    const exports = sync as Record<string, unknown>;
    for (const name of FUNCTIONS) expect(typeof exports[name], name).toBe('function');
    for (const name of INTERNAL) expect(exports[name], name).toBeUndefined();
  });
});
