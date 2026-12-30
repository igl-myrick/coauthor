// A time limit on each request (sync status design, §5): one that hangs would hold up every
// later sync, and the lock with them.

import type { SyncTransport } from './transport';

/** A request the server didn't answer in time. */
export class SyncTimeoutError extends Error {
  constructor(message = "The server didn't answer in time") {
    super(message);
    this.name = 'SyncTimeoutError';
  }
}

/**
 * `transport`, with each request given up after `ms`: the call rejects with `SyncTimeoutError`
 * and aborts its signal. An answer that comes later reaches nobody.
 */
export function withTimeLimit(transport: SyncTransport, ms: number): SyncTransport {
  async function limit<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeUp = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Rejected before the abort, so the transport's own abort error doesn't win.
        reject(new SyncTimeoutError());
        abort.abort();
      }, ms);
    });
    try {
      // Raced, not only signalled: a transport may ignore the signal, or not have got to it.
      return await Promise.race([request(abort.signal), timeUp]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    push: (batch) => limit((signal) => transport.push(batch, signal)),
    pull: (cursor, pageSize) => limit((signal) => transport.pull(cursor, pageSize, signal)),
  };
}
