import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecheckQueue } from './recheck-queue';

type Call = { documentId: string; final: boolean };

/** A `run` whose calls resolve only when the test says so. */
function controlledRun() {
  const calls: Call[] = [];
  const pending: ((ok: boolean) => void)[] = [];
  const run = (documentId: string, final: boolean) => {
    calls.push({ documentId, final });
    return new Promise<boolean>((resolve) => pending.push(resolve));
  };
  /** Resolves the oldest running call. */
  const finish = async (ok: boolean) => {
    pending.shift()?.(ok);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { calls, run, finish };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createRecheckQueue', () => {
  it('runs at most one at a time and once more after a burst', async () => {
    const { calls, run, finish } = controlledRun();
    const queue = createRecheckQueue({ run, retryDelays: [1000, 2000, 4000] });
    queue.notify('d');
    queue.notify('d');
    queue.notify('d');
    expect(calls).toHaveLength(1);
    await finish(true);
    expect(calls).toHaveLength(2);
    await finish(true);
    expect(calls).toHaveLength(2);
  });

  it('runs different documents independently', () => {
    const { calls, run } = controlledRun();
    const queue = createRecheckQueue({ run, retryDelays: [] });
    queue.notify('a');
    queue.notify('b');
    expect(calls.map((c) => c.documentId)).toEqual(['a', 'b']);
  });

  it('retries a failed run on the delays, then runs final', async () => {
    const { calls, run, finish } = controlledRun();
    const queue = createRecheckQueue({ run, retryDelays: [1000, 2000, 4000] });
    queue.notify('d');
    await finish(false);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    await finish(false);
    await vi.advanceTimersByTimeAsync(2000);
    await finish(false);
    await vi.advanceTimersByTimeAsync(4000);
    expect(calls.map((c) => c.final)).toEqual([false, false, false, true]);
    await finish(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(4);
  });

  it('a success resets the retries', async () => {
    const { calls, run, finish } = controlledRun();
    const queue = createRecheckQueue({ run, retryDelays: [1000] });
    queue.notify('d');
    await finish(false);
    await vi.advanceTimersByTimeAsync(1000);
    await finish(true);
    queue.notify('d');
    await finish(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.map((c) => c.final)).toEqual([false, true, false, true]);
  });

  it('a notification during a retry wait runs at once', async () => {
    const { calls, run, finish } = controlledRun();
    const queue = createRecheckQueue({ run, retryDelays: [1000] });
    queue.notify('d');
    await finish(false);
    queue.notify('d');
    expect(calls).toHaveLength(2);
  });

  it('the generation moves on notify and advance, not on recheck', () => {
    const { run } = controlledRun();
    const queue = createRecheckQueue({ run, retryDelays: [] });
    const start = queue.generation();
    queue.notify('a');
    queue.notify('b');
    queue.recheck('a');
    expect(queue.generation()).toBe(start + 2);
    queue.advance();
    expect(queue.generation()).toBe(start + 3);
  });

  it('idle waits for running, queued and retrying work', async () => {
    const { run, finish } = controlledRun();
    const queue = createRecheckQueue({ run, retryDelays: [1000] });
    let idle = false;
    queue.notify('d');
    void queue.idle().then(() => (idle = true));
    await finish(false);
    expect(idle).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    await finish(true);
    expect(idle).toBe(true);
  });

  it('stop cancels pending retries', async () => {
    const { calls, run, finish } = controlledRun();
    const queue = createRecheckQueue({ run, retryDelays: [1000] });
    queue.notify('d');
    await finish(false);
    queue.stop();
    await vi.advanceTimersByTimeAsync(5000);
    queue.notify('d');
    expect(calls).toHaveLength(1);
  });
});
