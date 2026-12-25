// What the server has of a document, read from its own sync messages: whenever a client starts a
// sync, the server replies with its state vector (sync step 1), then with what the client lacks and
// every deletion it knows (sync step 2). Together they make a snapshot (background upload design,
// "Asking the server what it has").

import { MessageType, type onMessageParameters } from '@hocuspocus/provider';
import * as Y from 'yjs';

export type ServerAnswer = {
  /** What the server has. */
  onServer: Y.Snapshot;
  /**
   * Whether that is everything in `doc` now. Edits `doc` was sent without the ones they build
   * on don't count (`hasIntegrated`).
   */
  hasAllOf(doc: Y.Doc): boolean;
};

// The sync protocol's message types.
const SYNC_STEP_1 = 0;
const SYNC_STEP_2 = 1;

/**
 * Whether `onServer` has every edit and deletion `doc` has integrated. Yjs keeps an edit whose
 * predecessor is missing apart, as pending, and `encodeStateAsUpdate` includes those. They must not
 * count: they normally came from the server, which holds them as pending too, so its state vector
 * never reaches them until their author sends the missing edit, and that may never happen. An edit
 * made here is integrated, unless an earlier one failed to save before the document was reopened;
 * its saved change then still counts as waiting (`waitingContent`).
 */
export function hasIntegrated(onServer: Y.Snapshot, doc: Y.Doc): boolean {
  const local = Y.snapshot(doc);
  for (const [client, clock] of local.sv) {
    if ((onServer.sv.get(client) ?? 0) < clock) return false;
  }
  return Y.equalDeleteSets(onServer.ds, Y.mergeDeleteSets([onServer.ds, local.ds]));
}

/**
 * Whether `doc` has everything the server has integrated. The reverse of `hasIntegrated`: a
 * deletion the server holds as pending, of text it lacks itself, doesn't count.
 */
export function hasAllOfServer(doc: Y.Doc, onServer: Y.Snapshot): boolean {
  const { sv, ds } = Y.snapshot(doc);
  for (const [client, clock] of onServer.sv) {
    if ((sv.get(client) ?? 0) < clock) return false;
  }
  for (const [client, deletions] of onServer.ds.clients) {
    const reached = onServer.sv.get(client) ?? 0;
    const own = ds.clients.get(client) ?? [];
    // Both are sorted and joined up, so one entry of `own` holds all of a deletion, or none does.
    let at = 0;
    for (const { clock, len } of deletions) {
      const end = Math.min(clock + len, reached);
      if (clock >= end) break;
      let entry = own[at];
      while (entry !== undefined && entry.clock + entry.len < end) entry = own[++at];
      if (entry === undefined || entry.clock > clock) return false;
    }
  }
  return true;
}

/** Collects one connection's sync messages into the server's answers. */
export function createAnswerReader(): {
  /** Reads a raw provider message; an answer when it completes one, else null. Ignores malformed ones. */
  read(message: onMessageParameters['message']): ServerAnswer | null;
  /** Forgets a half-read answer (the connection dropped). */
  reset(): void;
} {
  /** From a step 1 whose step 2 hasn't come yet. */
  let stateVector: Map<number, number> | null = null;

  function readAnswer(message: onMessageParameters['message']): ServerAnswer | null {
    message.readVarString(); // The document's name; the provider only gets its own.
    if (message.readVarUint() !== MessageType.Sync) return null;
    const syncType: number = message.readVarUint();
    if (syncType === SYNC_STEP_1) {
      stateVector = null;
      stateVector = Y.decodeStateVector(message.readVarUint8Array());
      return null;
    }
    if (syncType !== SYNC_STEP_2 || stateVector === null) return null;
    const vector = stateVector;
    stateVector = null;
    // Merged with nothing, the set is sorted and joined up, as the comparisons with it need. It can
    // name deletions the server holds as pending, of text it lacks. They claim nothing false: the
    // vector doesn't reach that text, so neither a doc nor a saved change that has it is covered.
    const deleted = Y.mergeDeleteSets([Y.decodeUpdate(message.readVarUint8Array()).ds]);
    const onServer = Y.createSnapshot(deleted, vector);
    return { onServer, hasAllOf: (doc) => hasIntegrated(onServer, doc) };
  }

  return {
    read(message) {
      try {
        return readAnswer(message);
      } catch {
        // Malformed: the provider reports it when it applies the message.
        return null;
      }
    },
    reset() {
      stateVector = null;
    },
  };
}
