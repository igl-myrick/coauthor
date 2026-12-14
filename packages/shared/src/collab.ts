// What the collaboration server and its clients agree on over the wire (spec §7, ADR 0004):
// document names, why a connection is refused, and the outdated-schema message.

import type { Uuid } from './rows';

/** The two Yjs documents each document has (spec §7.1). */
export type DocumentKind = 'content' | 'comments';

const NAME = /^doc:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(:comments)?$/;

/** A document's name on the server: `doc:{id}` for its content, `doc:{id}:comments`. */
export function documentName(documentId: Uuid, kind: DocumentKind): string {
  return kind === 'comments' ? `doc:${documentId}:comments` : `doc:${documentId}`;
}

/**
 * The document and kind a name refers to, or null when the name is not one of ours. IDs are
 * canonical lowercase UUIDs.
 */
export function parseDocumentName(name: string): { documentId: Uuid; kind: DocumentKind } | null {
  const match = NAME.exec(name);
  if (!match?.[1]) return null;
  return { documentId: match[1], kind: match[2] ? 'comments' : 'content' };
}

/**
 * Why the server refuses a connection, sent as the refusal's reason. `unauthorized`: the
 * token failed. `unavailable`: the access check itself failed (the database could not be
 * reached). The rest are access decisions.
 */
export const REFUSAL_REASONS = [
  'unauthorized',
  'invalid_name',
  'not_found',
  'forbidden',
  'trashed',
  'unavailable',
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/** A decision about the document: retrying the same connection gets the same answer. */
export type FinalRefusalReason = Exclude<RefusalReason, 'unauthorized' | 'unavailable'>;

export function isFinalRefusal(reason: string): reason is FinalRefusalReason {
  return (
    reason === 'invalid_name' ||
    reason === 'not_found' ||
    reason === 'forbidden' ||
    reason === 'trashed'
  );
}

/** The server's stateless message to a client whose content schema is older (ADR 0004). */
export type OutdatedSchemaMessage = { type: 'outdated_schema'; serverVersion: number };

/**
 * Why the server closes a document connection it had admitted, when access changes while
 * connected (spec §7.2). The final refusal reasons mean the same as at admission;
 * `unavailable`: access couldn't be re-checked, so try again later; `reconnect`: write access
 * was raised, so connect again for a fresh sync.
 */
export const CLOSE_REASONS = [
  'invalid_name',
  'not_found',
  'forbidden',
  'trashed',
  'unavailable',
  'reconnect',
] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

/** The server's stateless message to a connection whose write access was lowered. */
export type AccessChangedMessage = { type: 'access_changed'; readOnly: true };
