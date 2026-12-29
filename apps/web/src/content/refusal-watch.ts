// When an entry's docs are reset because the server refused edits in them (refused edits design,
// §2): as soon as this device has the lowered role, one doc at a time, and again after a while if
// that failed. Plain TypeScript; the content manager says what may be refused and does the resets.

import type { DocumentKind } from '@coauthor/shared';
import type { ResetOutcome } from './reset-refused';

export type RefusalWatch = {
  /** Looks again at what may be refused; called whenever that may have changed. */
  check(): void;
  /**
   * Resets a doc now, or joins its reset in progress; after another doc's, it waits its turn. Whoever
   * asks tries again if it fails, except for a doc being watched. Never rejects.
   */
  reset(kind: DocumentKind): Promise<ResetOutcome>;
  /** Starts nothing more. A reset in progress is left to end by itself. */
  stop(): void;
};

/** A doc that may be refused, from when it does until it doesn't. */
type Watched = {
  stopRole: () => void;
  /** Whether the role on this device is too low to write it, as last heard. */
  lowered: boolean;
  /** A reset is due, as soon as it may start. */
  due: boolean;
  retry: ReturnType<typeof setTimeout> | null;
};

/**
 * Content first: its reset settles the comments on refused text. A doc that is reset closes the
 * entry with it, and the entry opened next finds what else is refused.
 */
const ORDER: readonly DocumentKind[] = ['content', 'comments'];

export function createRefusalWatch(options: {
  /** Whether the server's last answer leaves something of the doc refused. */
  mayBeRefused: (kind: DocumentKind) => boolean;
  /** False while something the reset needs is still on its way; `check` follows once it isn't. */
  mayStart: (kind: DocumentKind) => boolean;
  /**
   * Tells whether the user's role on this device is too low to write the doc, now and after every
   * change. Returns the unsubscribe.
   */
  watchRole: (kind: DocumentKind, onRole: (lowered: boolean) => void) => () => void;
  /** Never rejects. */
  reset: (kind: DocumentKind) => Promise<ResetOutcome>;
  /** How long after a failed reset the next one starts. */
  retryMs: number;
}): RefusalWatch {
  const { mayBeRefused, mayStart, watchRole, retryMs } = options;
  const watched = new Map<DocumentKind, Watched>();
  let running: { kind: DocumentKind; outcome: Promise<ResetOutcome> } | null = null;
  let stopped = false;

  function clearRetry(doc: Watched): void {
    if (doc.retry !== null) clearTimeout(doc.retry);
    doc.retry = null;
  }

  function begin(kind: DocumentKind): void {
    const doc: Watched = { stopRole: () => undefined, lowered: false, due: false, retry: null };
    watched.set(kind, doc);
    doc.stopRole = watchRole(kind, (lowered) => {
      if (watched.get(kind) !== doc) return;
      clearRetry(doc);
      doc.lowered = lowered;
      doc.due = lowered;
      startDue();
    });
  }

  function end(kind: DocumentKind, doc: Watched): void {
    watched.delete(kind);
    clearRetry(doc);
    doc.stopRole();
  }

  function startDue(): void {
    if (stopped || running !== null) return;
    const kind = ORDER.find((each) => watched.get(each)?.due === true && mayStart(each));
    if (kind !== undefined) void reset(kind);
  }

  function onOutcome(kind: DocumentKind, outcome: ResetOutcome): void {
    running = null;
    const doc = watched.get(kind);
    // One failure, such as an edit saved meanwhile, must not leave it until the next reconnect.
    if (outcome === 'failed' && doc !== undefined && doc.lowered && !doc.due) {
      doc.retry = setTimeout(() => {
        doc.retry = null;
        doc.due = true;
        startDue();
      }, retryMs);
    }
    startDue();
  }

  function reset(kind: DocumentKind): Promise<ResetOutcome> {
    if (stopped) return Promise.resolve('not-now');
    if (running !== null) {
      return running.kind === kind ? running.outcome : running.outcome.then(() => reset(kind));
    }
    const doc = watched.get(kind);
    if (doc !== undefined) {
      clearRetry(doc);
      doc.due = false;
    }
    const outcome = options.reset(kind).then((result) => {
      onOutcome(kind, result);
      return result;
    });
    running = { kind, outcome };
    return outcome;
  }

  return {
    check() {
      if (stopped) return;
      for (const kind of ORDER) {
        const doc = watched.get(kind);
        if (!mayBeRefused(kind)) {
          if (doc !== undefined) end(kind, doc);
        } else if (doc === undefined) begin(kind);
      }
      startDue();
    },
    reset,
    stop() {
      stopped = true;
      for (const [kind, doc] of [...watched]) end(kind, doc);
    },
  };
}
