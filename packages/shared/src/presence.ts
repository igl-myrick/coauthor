// Presence (Yjs awareness) as peers receive it from the collaboration server (presence design,
// 4.1a). The server sets `user` from the connection and drops every other field it doesn't
// know, so a client can't speak for anyone else. Not part of the content schema.

import type { Uuid } from './rows';

/** A Yjs relative position as `Y.relativePositionToJSON` writes it. */
export type RelativePositionJSON = Record<string, unknown>;

/** The caret and selection `yCursorPlugin` publishes. */
export type PresenceCursor = { anchor: RelativePositionJSON; head: RelativePositionJSON };

/** A presence state as peers receive it: `user` is always set by the server. */
export type PresenceState = { user: { id: Uuid }; cursor: PresenceCursor | null };
