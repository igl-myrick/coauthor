// The server's startup check (task 3.1): proves the database is reachable and that LISTEN
// works on the connection, which Supabase's session-mode pooler must support for 4.3's
// access changes. A failure names the step and never carries the connection string.
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';

export type DatabaseCheckStep = 'connect' | 'listen' | 'notify' | 'timeout';

/** What is kept of an underlying error: never the error itself, which can carry options. */
export type DatabaseCheckCause = { message: string; code?: string };

export class DatabaseCheckError extends Error {
  constructor(
    readonly step: DatabaseCheckStep,
    override readonly cause: DatabaseCheckCause,
  ) {
    super(`Database check failed at ${step}: ${cause.message}`);
    this.name = 'DatabaseCheckError';
  }
}

const CHANNEL = 'collab_startup_check';
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Runs `select 1` (which also proves prepared statements work through the pooler), then a
 * LISTEN/NOTIFY round trip with a random payload. Give it a client of its own: postgres.js
 * keeps its LISTEN connection open until the client ends.
 */
export async function checkDatabase(
  sql: postgres.Sql,
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const payload = randomUUID();

  await step('connect', () => sql`select 1`);

  let received: () => void = () => {};
  const arrived = new Promise<void>((resolve) => {
    received = resolve;
  });
  const listener = await step('listen', () =>
    sql.listen(CHANNEL, (value) => {
      if (value === payload) received();
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await step('notify', () => sql.notify(CHANNEL, payload));
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    if ((await Promise.race([arrived, timedOut])) === 'timeout') {
      throw new DatabaseCheckError('timeout', {
        message: `no notification within ${timeoutMs} ms`,
      });
    }
  } finally {
    clearTimeout(timer);
    await listener.unlisten().catch(() => {});
  }
}

async function step<T>(name: DatabaseCheckStep, run: () => PromiseLike<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new DatabaseCheckError(name, causeOf(error));
  }
}

function causeOf(error: unknown): DatabaseCheckCause {
  if (!(error instanceof Error)) return { message: String(error) };
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? { message: error.message, code } : { message: error.message };
}
