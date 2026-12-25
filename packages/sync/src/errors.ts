// Errors the repository functions throw. Each one means nothing was written.

import type { DocumentAtRisk } from './at-risk';

/** No user is signed in on this database (`syncMeta.userId` is missing). */
export class NotSignedInError extends Error {
  constructor() {
    super('No user is signed in on this device');
    this.name = 'NotSignedInError';
  }
}

/**
 * Clearing the local data would lose unsaved changes: ones the server may not have, or a copy
 * set aside from refused edits. Nothing was cleared.
 * `documents` is every document at risk, for the confirmation (sign-out design).
 */
export class UnsyncedChangesError extends Error {
  readonly documents: readonly DocumentAtRisk[];

  constructor(documents: readonly DocumentAtRisk[]) {
    super(`${documents.length} document(s) on this device may have unsaved changes`);
    this.name = 'UnsyncedChangesError';
    this.documents = documents;
  }
}

/**
 * The document, or a grant the call needs, is not in the local database. The UI offers
 * actions only on rows it shows, so this means a bug or a race with a pull.
 */
export class DocumentNotFoundError extends Error {
  readonly documentId: string;

  constructor(documentId: string) {
    super(`Document ${documentId} is not on this device`);
    this.name = 'DocumentNotFoundError';
    this.documentId = documentId;
  }
}

/**
 * `syncMeta.userId` differs from the user a sync run, or a sign-out, is for. Nothing was written.
 * The worker stops the run and never reports it.
 */
export class UserChangedError extends Error {
  constructor() {
    super('The signed-in user on this device changed');
    this.name = 'UserChangedError';
  }
}
