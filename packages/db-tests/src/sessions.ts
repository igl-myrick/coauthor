// A kit for concurrency tests: sessions on connections of their own, whose transactions
// a test opens, leaves uncommitted while another session runs, and then commits.
import type postgres from 'postgres';
import { expect } from 'vitest';
import { sql } from './harness';

export type Session = {
  /** The reserved connection. Queries run in whatever transaction the session opened. */
  readonly sql: postgres.ReservedSql;
  /** The connection's backend pid, for expectBlocked. */
  readonly pid: number;
  /** Begins a transaction as `postgres` (bypasses RLS, as server-side code does). */
  begin(): Promise<void>;
  /** Begins a transaction as the signed-in user `userId`, as PostgREST runs an RPC. */
  beginAs(userId: string): Promise<void>;
  commit(): Promise<void>;
};

/**
 * Runs `fn` with `count` sessions, then rolls back whatever they left open and releases
 * their connections, even if `fn` throws.
 */
export async function withSessions<T>(
  count: number,
  fn: (sessions: Session[]) => Promise<T>,
): Promise<T> {
  const conns: postgres.ReservedSql[] = [];
  try {
    const sessions: Session[] = [];
    for (let i = 0; i < count; i++) {
      const conn = await sql.reserve();
      conns.push(conn);
      const [r] = await conn<{ pid: number }[]>`select pg_backend_pid() as pid`;
      sessions.push({
        sql: conn,
        pid: r!.pid,
        begin: async () => {
          await conn`begin`;
        },
        beginAs: async (userId) => {
          await conn`begin`;
          await conn`set local role authenticated`;
          await conn`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: 'authenticated' })}, true)`;
        },
        commit: async () => {
          await conn`commit`;
        },
      });
    }
    return await fn(sessions);
  } finally {
    for (const conn of conns) {
      await conn`rollback`.catch(() => undefined); // a warning only, if nothing is open
      conn.release();
    }
  }
}

/** Settles a query into null or its error, so a rejection is never unhandled while we wait. */
export function settle(query: PromiseLike<unknown>): Promise<unknown> {
  return Promise.resolve(query).then(
    () => null,
    (e: unknown) => e,
  );
}

/** The message of a settled error; fails the test if it is not an Error. */
export function errorMessage(e: unknown): string {
  expect(e).toBeInstanceOf(Error);
  return (e as Error).message;
}

/** Fails unless `waiter` is soon waiting on a lock held by `blocker`. */
export async function expectBlocked(waiter: Session, blocker: Session): Promise<void> {
  let blocked = false;
  for (let i = 0; i < 100 && !blocked; i++) {
    const [r] = await sql<{ blocked: boolean }[]>`
      select ${blocker.pid}::int = any (pg_blocking_pids(${waiter.pid}::int)) as blocked`;
    blocked = r!.blocked;
    if (!blocked) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(blocked, `backend ${waiter.pid} waits on a lock held by ${blocker.pid}`).toBe(true);
}
