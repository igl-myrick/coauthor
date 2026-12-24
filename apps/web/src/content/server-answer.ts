// What the server has of a document, read from its own sync messages: whenever a client starts a
// sync, the server replies with its state vector (sync step 1), then with what the client lacks and
// every deletion it knows (sync step 2). Together they make a snapshot (background upload design,
// "Asking the server what it has").

import { MessageType, type onMessageParameters } from '@hocuspocus/provider';
import * as Y from 'yjs';

export type ServerAnswer = {
  /** What the server has. */
  onServer: Y.Snapshot;
  /** Whether that is everything in `doc` now. */
  hasAllOf(doc: Y.Doc): boolean;
};

// The sync protocol's message types.
const SYNC_STEP_1 = 0;
const SYNC_STEP_2 = 1;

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
    const onServer = Y.createSnapshot(Y.decodeUpdate(message.readVarUint8Array()).ds, vector);
    return {
      onServer,
      hasAllOf: (doc) =>
        Y.snapshotContainsUpdate(
          onServer,
          Y.encodeStateAsUpdate(doc, Y.encodeStateVector(onServer.sv)),
        ),
    };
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
