// Errors the repository functions throw. Each one means nothing was written.

/** No user is signed in on this database (`syncMeta.userId` is missing). */
export class NotSignedInError extends Error {
  constructor() {
    super('No user is signed in on this device');
    this.name = 'NotSignedInError';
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
 * `syncMeta.userId` differs from the user a sync run belongs to. Internal: the worker
 * stops the run, and nothing is written.
 */
export class UserChangedError extends Error {
  constructor() {
    super('The signed-in user changed during the sync run');
    this.name = 'UserChangedError';
  }
}
