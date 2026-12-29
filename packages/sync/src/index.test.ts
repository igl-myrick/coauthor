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
  'UnsyncedChangesError',
  'UserChangedError',
  'bindUser',
  'clearLocalData',
  'signedInUserId',
  'documentsAtRisk',
  'noticesWithoutCopy',
  'watchDocumentsAtRisk',
  'waitingDocuments',
  'watchWaitingDocuments',
  'createSyncWorker',
  'SyncAuthError',
  'isRejectedCreate',
  'dismissRejectedChanges',
  'retryCreate',
  'discardRejectedCreate',
  'loweredRole',
  'resetToServer',
  'saveSetAside',
  'discardSetAside',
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
  'recordRejection',
  'documentIdOf',
  'pushAll',
  'pullAll',
  'resetAll',
  'PushResultMismatchError',
  'fakeTransport',
  'fakeLocks',
];

describe('@coauthor/sync', () => {
  it('exports the repository functions, the sync worker and nothing internal', () => {
    const exports = sync as Record<string, unknown>;
    for (const name of FUNCTIONS) expect(typeof exports[name], name).toBe('function');
    for (const name of INTERNAL) expect(exports[name], name).toBeUndefined();
  });
});
