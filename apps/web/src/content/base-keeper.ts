// Keeps the base of an open document: its content from when this device was last in step with
// the server, which edits made since are later compared with (overlapping edits design, §2).
// Plain TypeScript; the content manager owns one for each entry.

import * as Y from 'yjs';
import { warnUnlessClosing } from './warn-unless-closing';

/**
 * `in-step`: connected, and the server has had everything. `apart`: not so. `unknown`: the server
 * doesn't have the document yet, so there is nothing to compare with.
 */
export type Standing = 'in-step' | 'apart' | 'unknown';

export type BaseKeeper = {
  /** Looks at `standing` again: the connection's state may have changed. */
  check(): void;
  /** Keeps nothing more. What was asked for already is still saved, or removed. */
  stop(): void;
};

export function createBaseKeeper(options: {
  doc: Y.Doc;
  standing: () => Standing;
  /** Whether the server has said it has everything in `doc`. */
  serverHasAll: () => boolean;
  save: (state: Uint8Array) => Promise<void>;
  remove: () => Promise<void>;
}): BaseKeeper {
  const { doc, standing, serverHasAll, save, remove } = options;
  /** What `check` last saw. */
  let last: Standing = 'unknown';
  let hadAll = false;
  /** Whether this stretch apart has its base already. */
  let kept = false;
  /** The content before the edit being made, until it is known to change something. */
  let before: Uint8Array | null = null;
  let stopped = false;
  let queue = Promise.resolve();

  /** One at a time, in order, so that a remove never overtakes the save it is for. */
  function enqueue(work: () => Promise<void>): void {
    queue = queue.then(work).catch((error: unknown) => {
      // Without a base, these edits merge as they would have without this.
      warnUnlessClosing('Keeping the content from before going offline failed', error);
    });
  }

  function keep(state: Uint8Array): void {
    kept = true;
    before = null;
    enqueue(() => save(state));
  }

  // Yjs discards deleted text as a transaction ends, so the copy is made before one starts. Only
  // an own edit is local: changes from the server, other tabs and storage are applied as updates.
  function onBeforeTransaction(transaction: Y.Transaction): void {
    if (!transaction.local || kept || standing() !== 'apart') return;
    // An edit that sets off another begins the second before the first is told: keep the first's.
    before ??= Y.encodeStateAsUpdate(doc);
  }

  function onUpdate(
    _update: Uint8Array,
    _origin: unknown,
    _doc: Y.Doc,
    transaction: Y.Transaction,
  ): void {
    if (transaction.local && before !== null) keep(before);
  }

  /** What was copied for a transaction that changed nothing is no use to a later one. */
  function onAllDone(): void {
    before = null;
  }

  doc.on('beforeTransaction', onBeforeTransaction);
  doc.on('update', onUpdate);
  doc.on('afterAllTransactions', onAllDone);

  return {
    check() {
      if (stopped) return;
      const now = standing();
      const hasAll = serverHasAll();
      const was = last;
      const caughtUp = hasAll && !hadAll;
      last = now;
      hadAll = hasAll;
      if (now === 'in-step') {
        kept = false;
        // Also when this tab saved none: one may be left from before the app last closed, or come
        // from another tab that never got in step, whose edits this one uploaded.
        if (was !== 'in-step' || caughtUp) enqueue(remove);
      } else if (was === 'in-step' && !kept && !hasAll) {
        // Edits on their way may not have arrived, and wait with those made from now on.
        keep(Y.encodeStateAsUpdate(doc));
      }
    },
    stop() {
      stopped = true;
      doc.off('beforeTransaction', onBeforeTransaction);
      doc.off('update', onUpdate);
      doc.off('afterAllTransactions', onAllDone);
    },
  };
}
