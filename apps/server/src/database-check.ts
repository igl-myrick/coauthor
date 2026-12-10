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

  // Bounded by the client's connect_timeout, which lasts until the server is ready.
  await step('connect', () => sql`select 1`);

  // One deadline for everything after connect: a pooler can accept the connection and then
  // stall on LISTEN or NOTIFY, and postgres.js has no query timeout.
  const deadline = Date.now() + timeoutMs;
  let received: () => void = () => {};
  const arrived = new Promise<void>((resolve) => {
    received = resolve;
  });
  const listener = await step(
    'listen',
    () =>
      sql.listen(CHANNEL, (value) => {
        if (value === payload) received();
      }),
    deadline,
  );
  try {
    await step('notify', () => sql.notify(CHANNEL, payload), deadline);
    await step('timeout', () => arrived, deadline);
  } finally {
    // Bounded too: on a stalled connection UNLISTEN may never answer. Ending the client
    // closes the listener anyway.
    await withDeadline(listener.unlisten(), Date.now() + UNLISTEN_TIMEOUT_MS).catch(() => {});
  }
}

const UNLISTEN_TIMEOUT_MS = 1000;

class DeadlinePassed extends Error {}

async function step<T>(
  name: DatabaseCheckStep,
  run: () => PromiseLike<T>,
  deadline?: number,
): Promise<T> {
  try {
    return deadline === undefined ? await run() : await withDeadline(run(), deadline);
  } catch (error) {
    if (error instanceof DeadlinePassed) {
      throw new DatabaseCheckError(name, { message: 'no answer before the deadline' });
    }
    throw new DatabaseCheckError(name, causeOf(error));
  }
}

async function withDeadline<T>(promise: PromiseLike<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlinePassed()), Math.max(0, deadline - Date.now()));
  });
  try {
    return await Promise.race([promise, passed]);
  } finally {
    clearTimeout(timer);
  }
}

function causeOf(error: unknown): DatabaseCheckCause {
  if (!(error instanceof Error)) return { message: String(error) };
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? { message: error.message, code } : { message: error.message };
}
