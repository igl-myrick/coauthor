// The server's presence check (presence design, 4.1a): every presence state a client sends is
// rewritten to say whose it is, from the connection, and keeps only the fields the app uses.
//
// Ownership is judged per user, not per connection: every provider a device creates for a
// document reuses its `doc.clientID`, so after a quick reconnect the old, not yet noticed
// connection still owns that client ID. A per-connection rule would hide the user's real
// presence until the old one timed out. Since `user` is always stamped, letting the same user
// take their own client ID over can never show anyone else's name.

import type {
  DocumentKind,
  PresenceCursor,
  PresenceState,
  RelativePositionJSON,
  Uuid,
  YjsId,
} from '@coauthor/shared';

/** The longest a cursor position may serialize to; real ones are a few dozen characters. */
export const MAX_POSITION_LENGTH = 1024;

/**
 * The content fragment's root name, the one `tname` a position may carry. Equal to
 * `CONTENT_FIELD` in `@coauthor/editor` (a test checks it); not imported, so the server doesn't
 * bundle the schema.
 */
export const CONTENT_ROOT_NAME = 'default';

const POSITION_KEYS = new Set(['item', 'type', 'tname', 'assoc']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isId(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    Object.keys(value).length === 2 &&
    isCount(value.client) &&
    isCount(value.clock)
  );
}

/**
 * A position in exactly the shape Yjs writes, as clean JSON (`Y.relativePositionToJSON`), or
 * null. `yCursorPlugin` publishes `Y.RelativePosition` objects, which serialize with null
 * for the fields they lack; those are dropped, and Yjs reads both forms alike. Peers' editors
 * read every relayed position, and a malformed one makes Yjs throw there.
 */
function cleanPosition(value: unknown): RelativePositionJSON | null {
  if (!isPlainObject(value) || JSON.stringify(value).length > MAX_POSITION_LENGTH) return null;
  if (Object.keys(value).some((key) => !POSITION_KEYS.has(key))) return null;
  const present = (field: unknown) => field !== undefined && field !== null;
  const { item, type, tname, assoc } = value;
  if (present(item) && !isId(item)) return null;
  if (present(type) && !isId(type)) return null;
  if (present(tname) && tname !== CONTENT_ROOT_NAME) return null;
  if (present(assoc) && !Number.isSafeInteger(assoc)) return null;
  if (!present(item) && !present(type) && !present(tname)) return null;
  const clean: RelativePositionJSON = {};
  if (present(type)) clean.type = type as YjsId;
  if (present(tname)) clean.tname = CONTENT_ROOT_NAME;
  if (present(item)) clean.item = item as YjsId;
  if (present(assoc)) clean.assoc = assoc as number;
  return clean;
}

/** A cursor as `yCursorPlugin` writes it, or null for anything else. */
export function cleanCursor(value: unknown): PresenceCursor | null {
  if (!isPlainObject(value)) return null;
  const anchor = cleanPosition(value.anchor);
  const head = cleanPosition(value.head);
  if (anchor === null || head === null) return null;
  return { anchor, head };
}

/**
 * Cleans one incoming awareness update in place, as Hocuspocus's `beforeHandleAwareness`
 * hands it over: what is left is what peers receive.
 */
export function checkPresence(update: {
  userId: Uuid;
  kind: DocumentKind;
  /** Mutated in place: Hocuspocus re-encodes what is left. */
  states: Map<number, Record<string, unknown>>;
  /** Mutated in place. */
  removedClients: Set<number>;
  /** The user whose connection owns a client ID on this document, or null if none does. */
  ownerOf: (clientId: number) => Uuid | null;
}): void {
  const { userId, kind, states, removedClients, ownerOf } = update;
  // Presence on the comments document has no use until comments (4.10).
  if (kind === 'comments') {
    states.clear();
    removedClients.clear();
    return;
  }
  const othersOwn = (clientId: number) => {
    const owner = ownerOf(clientId);
    return owner !== null && owner !== userId;
  };
  for (const [clientId, state] of states) {
    if (othersOwn(clientId)) {
      states.delete(clientId);
      continue;
    }
    const clean: PresenceState = { user: { id: userId }, cursor: cleanCursor(state.cursor) };
    states.set(clientId, clean);
  }
  for (const clientId of removedClients) {
    if (othersOwn(clientId)) removedClients.delete(clientId);
  }
}
