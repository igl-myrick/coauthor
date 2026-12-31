// Tells other tabs that this one has edits to a document that are saved nowhere else (refused
// edits, small fixes): if one of them reset the document first, those edits would be lost.

export type UnsavedLock = {
  /** Holds the lock while `unsaved`; called whenever that may have changed. */
  update(unsaved: boolean): void;
  /**
   * Whether another tab holds it. False while this one does: it must save its own edits before it
   * waits for others, or two such tabs would wait for each other. The caller looks at its own.
   */
  heldElsewhere(): Promise<boolean>;
};

/** Without Web Locks, nothing is held, and nothing is seen to be. */
export function createUnsavedLock(
  locks: Pick<LockManager, 'request' | 'query'> | undefined,
  name: string,
): UnsavedLock {
  let release: (() => void) | null = null;
  /** Settles once the browser has let go of the last one held here. */
  let letGo: Promise<unknown> = Promise.resolve();

  return {
    update(unsaved) {
      if (locks === undefined || unsaved === (release !== null)) return;
      if (!unsaved) {
        release?.();
        release = null;
        return;
      }
      // Released before it is granted, the lock is let go as soon as it is.
      const released = new Promise<void>((resolve) => (release = resolve));
      // Shared, as several tabs may have such edits.
      letGo = locks
        .request(name, { mode: 'shared' }, () => released)
        .catch((error: unknown) => {
          console.warn('Holding the lock for unsaved edits failed', error);
        });
    },
    async heldElsewhere() {
      if (locks === undefined || release !== null) return false;
      await letGo;
      const { held = [] } = await locks.query();
      return held.some((lock) => lock.name === name);
    },
  };
}
