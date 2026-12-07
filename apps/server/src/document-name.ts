// Document names on the collaboration server (spec §7.1): `doc:{id}` for a document's
// content and `doc:{id}:comments` for its comments. IDs are canonical lowercase UUIDs.

export type DocumentKind = 'content' | 'comments';

const NAME = /^doc:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(:comments)?$/;

/** The document and kind a name refers to, or null when the name is not one of ours. */
export function parseDocumentName(name: string): { documentId: string; kind: DocumentKind } | null {
  const match = NAME.exec(name);
  if (!match?.[1]) return null;
  return { documentId: match[1], kind: match[2] ? 'comments' : 'content' };
}
