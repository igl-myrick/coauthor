// Tells other tabs that this one has edits to a document that are saved nowhere else (refused
// edits, small fixes): if one of them reset the document first, those edits would be lost.

export type UnsavedLock = {
  /** Holds the lock while `unsaved`; called whenever that may have changed. */
  update(unsaved: boolean): void;
  /** Whether another tab holds it. False while this one does, so two never wait for each other. */
  heldElsewhere(): Promise<boolean>;
};

/** Without Web Locks, nothing is held, and nothing is seen to be. */
export function createUnsavedLock(
  locks: Pick<LockManager, 'request' | 'query'> | undefined,
  name: string,
): UnsavedLock {
  let release: (() => void) | null = null;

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
      locks
        .request(name, { mode: 'shared' }, () => released)
        .catch((error: unknown) => {
          console.warn('Holding the lock for unsaved edits failed', error);
        });
    },
    async heldElsewhere() {
      if (locks === undefined || release !== null) return false;
      const { held = [] } = await locks.query();
      return held.some((lock) => lock.name === name);
    },
  };
}
