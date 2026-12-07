// Whether a user may open a document on the collaboration server, and in which mode
// (spec §7.2, ADR 0004). The role comes from the database's `effective_role`, through
// `collab_access`; this module only maps it to a mode.
import { CONTENT_SCHEMA_VERSION } from '@coauthor/editor';
import type postgres from 'postgres';
import { parseDocumentName, type DocumentKind } from './document-name';

export type Refusal = 'unauthorized' | 'invalid_name' | 'not_found' | 'forbidden' | 'trashed';

export type Access =
  | {
      ok: true;
      documentId: string;
      kind: DocumentKind;
      readOnly: boolean;
      /** The client's content schema is older than the server's (ADR 0004). */
      outdatedSchema: boolean;
    }
  | { ok: false; reason: Refusal };

type Facts = {
  profile_live: boolean;
  document_exists: boolean;
  deleted_at: Date | null;
  purged_at: Date | null;
  role: string | null;
};

/** The kinds each role may write to (spec §2). A role not listed writes nothing. */
const WRITES: Record<string, readonly DocumentKind[]> = {
  owner: ['content', 'comments'],
  editor: ['content', 'comments'],
  commenter: ['comments'],
  viewer: [],
};

/** A schema version is a positive integer with no sign, spaces or leading zeros. */
function isOutdated(clientVersion: string | null): boolean {
  if (clientVersion === null || !/^[1-9][0-9]*$/.test(clientVersion)) return true;
  return Number(clientVersion) < CONTENT_SCHEMA_VERSION;
}

export async function checkAccess(
  sql: postgres.Sql,
  userId: string,
  documentName: string,
  clientSchemaVersion: string | null,
): Promise<Access> {
  const name = parseDocumentName(documentName);
  if (!name) return { ok: false, reason: 'invalid_name' };
  const { documentId, kind } = name;

  const [facts] = await sql<Facts[]>`
    select * from public.collab_access(${userId}, ${documentId})`;
  if (!facts?.profile_live) return { ok: false, reason: 'forbidden' };
  if (!facts.document_exists || facts.purged_at) return { ok: false, reason: 'not_found' };
  const writes = facts.role === null ? undefined : WRITES[facts.role];
  if (!writes) return { ok: false, reason: 'forbidden' };

  const outdatedSchema = kind === 'content' && isOutdated(clientSchemaVersion);
  if (facts.deleted_at) {
    if (facts.role !== 'owner') return { ok: false, reason: 'trashed' };
    return { ok: true, documentId, kind, readOnly: true, outdatedSchema };
  }
  const readOnly = !writes.includes(kind) || outdatedSchema;
  return { ok: true, documentId, kind, readOnly, outdatedSchema };
}
