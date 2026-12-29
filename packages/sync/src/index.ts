export * from './records';
export * from './database';
// Named, not `export *`: these modules also export helpers internal to the package.
export {
  createDocument,
  renameDocument,
  setAllowCopies,
  trashDocument,
  restoreDocument,
  purgeDocument,
} from './documents';
export { shareDocument, revokeAccess, leaveDocument, transferOwnership } from './grants';
export { setStarred, setArchived, recordOpened } from './userState';
export { dismissRejectedChanges, retryCreate, discardRejectedCreate } from './rejected';
export { loweredRole, resetToServer, saveSetAside, discardSetAside } from './refused-edits';
export {
  NotSignedInError,
  DocumentNotFoundError,
  UnsyncedChangesError,
  UserChangedError,
} from './errors';
export { bindUser, clearLocalData, type BindResult, type ClearOptions } from './session';
export {
  documentsAtRisk,
  noticesWithoutCopy,
  watchDocumentsAtRisk,
  type Agreed,
  type AtRiskOptions,
  type DocumentAtRisk,
} from './at-risk';
export { waitingDocuments, watchWaitingDocuments, type WaitingDocument } from './waiting';
export { signedInUserId } from './context';
export type { SyncHealth } from './health';
export { createSyncWorker, type SyncWorker, type SyncWorkerOptions } from './worker';
export { SyncAuthError, type SyncTransport } from './transport';
