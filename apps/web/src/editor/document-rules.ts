import type { Role } from '@coauthor/shared';
import type { ConnectionState } from '../content/connection-state';
import type { NotSaved } from '../rejected/use-rejected-changes';
import type { BannerKind } from './DocumentBanner';

/** What the open document's rules go by, as this device knows it now. */
export type DocumentFacts = {
  /** This user's role on this device. */
  role: Role | null;
  trashed: boolean;
  /** The local row's, which can be stale: the server's answer decides when a copy is made. */
  allowCopies: boolean;
  /** Changes the server rejected. They never block editing. */
  notSaved: NotSaved;
  /** The app is older than the server's content schema (ADR 0004). */
  appOutdated: boolean;
  /** The content holds something this app can't read (ADR 0004). */
  contentError: boolean;
  online: boolean;
  content: { loaded: boolean; connection: ConnectionState };
  /** Their connection is their own: a commenter's is writable while the content's is read-only. */
  comments: { loaded: boolean; connection: ConnectionState };
  /** Saving an edit or a comment on this device failed. It never blocks editing. */
  saveFailed: boolean;
  /** A copy is being made. */
  copying: boolean;
};

/** What Make a copy shows (copies design, "When Make a copy is enabled"). */
export type CopyAvailability =
  { kind: 'hidden' } | { kind: 'ready' } | { kind: 'busy' } | { kind: 'blocked'; reason: string };

/** What Export as HTML and Print show (import/export design, "The ⋯ menu"). */
export type ExportAvailability = { kind: 'hidden' } | { kind: 'ready' } | { kind: 'blocked' };

/** The share dialog's button: Share for the owner, People for others with access, or none. */
export type ShareAccess = 'share' | 'people' | null;

export type DocumentRules = {
  contentEditable: boolean;
  titleEditable: boolean;
  /** Start threads and reply; `commentRights` says what may be done to each thread. */
  writeComments: boolean;
  copy: CopyAvailability;
  export: ExportAvailability;
  share: ShareAccess;
  mayRestore: boolean;
  /** The server knows something about Trash that this device doesn't yet. */
  behindOnTrash: boolean;
  /** The server lowered this user's role, and this device doesn't have the new one yet. */
  behindOnRole: boolean;
  /** The server refuses this user the document, which is still on this device. */
  behindOnAccess: boolean;
  /** In the order they show. */
  banners: BannerKind[];
};

/**
 * What the open document allows now, and the banners that say so: the one place where the role,
 * Trash, the server's answer, the app's version and rejected changes are weighed against each
 * other. The role is given, never computed here: only `effective_role` does that.
 */
export function documentRules(facts: DocumentFacts): DocumentRules {
  const { role, trashed, appOutdated, contentError, notSaved } = facts;
  const { connection } = facts.content;
  const answer: Answer = {
    refusal: connection.kind === 'refused' ? connection.reason : null,
    readOnly: isReadOnly(connection, role),
    // Outdated per the design table: the store, or content this app can't read.
    outdated: appOutdated || contentError,
    // 2.3a: editors and owners edit, and a trashed document is read-only.
    localEditable: (role === 'owner' || role === 'editor') && !trashed,
  };
  const { refusal, readOnly, outdated, localEditable } = answer;

  return {
    contentEditable: localEditable && !outdated && refusal === null && !readOnly,
    // The title is metadata: being outdated doesn't lock it. A read-only answer to an outdated
    // app (the server's verdict, in the store) is about its version, so the server would still
    // accept a rename; to an app that only can't read this content, it is about the role.
    titleEditable: localEditable && refusal === null && !(readOnly && !appOutdated),
    writeComments: mayWriteComments(facts),
    copy: copyAvailability(facts, answer),
    export: exportAvailability(facts, answer),
    share:
      role === null || trashed || notSaved === 'create'
        ? null
        : role === 'owner'
          ? 'share'
          : 'people',
    mayRestore: trashed && role === 'owner',
    behindOnTrash:
      refusal === 'trashed' || (role === 'owner' && !trashed && !appOutdated && readOnly),
    behindOnRole:
      (role === 'editor' && !appOutdated && answersReadOnly(connection)) ||
      ((role === 'editor' || role === 'commenter') && answersReadOnly(facts.comments.connection)),
    behindOnAccess: refusal === 'forbidden' || refusal === 'not_found',
    banners: bannersFor(facts, answer),
  };
}

/** The facts as most rules read them. */
type Answer = {
  refusal: Extract<ConnectionState, { kind: 'refused' }>['reason'] | null;
  /** The server connected this device read-only, or had before the connection was lost. */
  readOnly: boolean;
  outdated: boolean;
  localEditable: boolean;
};

/** The server's answer now. */
function answersReadOnly(connection: ConnectionState): boolean {
  return connection.kind === 'connected' && connection.readOnly;
}

/**
 * The server's answer now, or while disconnected its last one, so going offline never unlocks a
 * user whose role was lowered. Not for an owner: theirs is only ever about Trash or the app's
 * version, and a document they restore offline is theirs to edit at once.
 */
function isReadOnly(connection: ConnectionState, role: Role | null): boolean {
  if (answersReadOnly(connection)) return true;
  return role !== 'owner' && 'wasReadOnly' in connection && connection.wasReadOnly === true;
}

/**
 * The server's answer about the comments doc is final; until it has one, the role on this device
 * decides. A refusal of the content is about the whole document, and only pauses the comments'
 * own connection. The app being outdated doesn't matter: the server takes its
 * comments (comments design).
 */
function mayWriteComments({ role, trashed, content, comments }: DocumentFacts): boolean {
  if (role === null || role === 'viewer' || trashed || !comments.loaded) return false;
  if (content.connection.kind === 'refused' || comments.connection.kind === 'refused') return false;
  return !isReadOnly(comments.connection, role);
}

/** Whether Make a copy can work now, and if not, the first reason why. */
function copyAvailability(facts: DocumentFacts, { refusal, outdated }: Answer): CopyAvailability {
  // Nothing to copy yet, or not live on the server, so `authorize_copy` can't pass. A refusal's
  // own banner says why.
  if (!facts.content.loaded || facts.trashed || facts.notSaved === 'create' || refusal !== null) {
    return { kind: 'hidden' };
  }
  // Content this app can't read in full would be copied with parts missing (ADR 0004).
  if (outdated) return { kind: 'blocked', reason: 'Update the app to make a copy' };
  const { connection } = facts.content;
  if (connection.kind === 'paused') {
    return { kind: 'blocked', reason: 'Sign in again to make a copy' };
  }
  if (!facts.online || connection.kind !== 'connected' || !connection.synced) {
    return { kind: 'blocked', reason: 'You need to be online to make a copy' };
  }
  if (!facts.allowCopies && facts.role !== 'owner') {
    return { kind: 'blocked', reason: 'The owner has turned off copying' };
  }
  return facts.copying ? { kind: 'busy' } : { kind: 'ready' };
}

/**
 * It reads local content, so being offline, in Trash, a rejected create and the owner's copy
 * setting don't matter: the setting only removes Make a copy.
 */
function exportAvailability(
  { content }: DocumentFacts,
  { refusal, outdated }: Answer,
): ExportAvailability {
  if (!content.loaded || refusal !== null) return { kind: 'hidden' };
  // Content this app can't read in full would be exported with parts missing (ADR 0004).
  return { kind: outdated ? 'blocked' : 'ready' };
}

/** The banners, in the design's order. */
function bannersFor(
  { role, trashed, notSaved, saveFailed, online, content }: DocumentFacts,
  { refusal, readOnly, outdated, localEditable }: Answer,
): BannerKind[] {
  const banners: BannerKind[] = [];
  // First: changes are at risk until they sync.
  if (saveFailed) {
    const offline = !online || content.connection.kind === 'offline';
    banners.push(offline ? 'not-saved-offline' : 'not-saved-online');
  }
  if (outdated) banners.push('outdated');
  if (notSaved !== null) {
    banners.push(notSaved === 'create' ? 'create-rejected' : 'changes-rejected');
  }
  if (refusal === 'forbidden' || refusal === 'not_found') banners.push('no-access');
  // The local row or the server says so; only the owner sees a trashed row here (the route).
  else if (trashed || refusal === 'trashed') banners.push('trashed');
  else if (refusal === null) {
    if (role === 'viewer' || role === 'commenter') banners.push(role);
    // Not for an owner: theirs is read-only only while this device and the server disagree on
    // whether it is in Trash (Trash design, "Between the local row and the server").
    else if (readOnly && localEditable && !outdated && role !== 'owner') banners.push('viewer');
  }
  return banners;
}
