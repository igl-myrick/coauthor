import { describe, expect, it, vi } from 'vitest';
import type { PushBatch, PushResults } from '@coauthor/shared';
import { page } from './testing';
import { SyncTimeoutError, withTimeLimit } from './time-limit';
import type { SyncTransport } from './transport';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const batch = [] as PushBatch;

/** Calls of both kinds, by name, so each case runs for push and pull. */
const calls = {
  push: (transport: SyncTransport) => transport.push(batch),
  pull: (transport: SyncTransport) => transport.pull(0, 500),
};

/** A transport whose two calls are both `answer`, and the signals they were given. */
function fake(answer: (signal: AbortSignal) => Promise<unknown>) {
  const signals: AbortSignal[] = [];
  const request = (signal?: AbortSignal) => {
    signals.push(signal!);
    return answer(signal!);
  };
  const transport: SyncTransport = {
    push: (_batch, signal) => request(signal) as Promise<PushResults>,
    pull: (_cursor, _limit, signal) => request(signal) as ReturnType<SyncTransport['pull']>,
  };
  return { transport, signals };
}

describe.each(['push', 'pull'] as const)('%s', (name) => {
  const call = calls[name];

  it('a request that never answers rejects with SyncTimeoutError and aborts its signal', async () => {
    // As `fetch` does: it rejects with its own error once aborted.
    const { transport, signals } = fake(
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );

    await expect(call(withTimeLimit(transport, 20))).rejects.toBeInstanceOf(SyncTimeoutError);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('an answer in time passes through, and its signal is never aborted', async () => {
    const answer = name === 'push' ? [] : page();
    const { transport, signals } = fake(() => Promise.resolve(answer));

    await expect(call(withTimeLimit(transport, 20))).resolves.toBe(answer);
    // Past the limit, to show that the timer no longer fires.
    await sleep(40);
    expect(signals[0]?.aborted).toBe(false);
  });

  it('a transport that ignores the signal is still given up', async () => {
    const { transport } = fake(() => new Promise(() => undefined));

    await expect(call(withTimeLimit(transport, 20))).rejects.toBeInstanceOf(SyncTimeoutError);
  });

  it('a late rejection is not unhandled', async () => {
    let fail: () => void = () => undefined;
    const late = vi.fn();
    const { transport } = fake(
      () =>
        new Promise((_, reject) => {
          fail = () => {
            late();
            reject(new Error('too late'));
          };
        }),
    );
    await expect(call(withTimeLimit(transport, 20))).rejects.toBeInstanceOf(SyncTimeoutError);

    fail();
    // Vitest fails the run on an unhandled rejection; give it the chance to appear.
    await sleep(20);
    expect(late).toHaveBeenCalled();
  });
});
