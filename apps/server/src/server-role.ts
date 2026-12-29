// The server's queries run as collab_server, whichever role it logs in as
// (docs/superpowers/specs/2026-12-11-collab-server-role-switch-design.md).
//
// The hosted shared pooler rejects custom roles' passwords, so the hosted server logs in as
// postgres. Each call runs in a transaction that first switches to collab_server; the role
// ends with the transaction, so a pooled connection never keeps it. A stopgap: it keeps our
// own code inside collab_server's three functions, not someone holding postgres's password.
import type postgres from 'postgres';

export const SERVER_ROLE = 'collab_server';

/**
 * Never settles, so postgres.js sends nothing more for the transaction. A new promise each time:
 * a shared one would hold on to every call that waits for it.
 */
const never = () => new Promise<never>(() => {});

/**
 * Runs `run` in a transaction as collab_server. If the switch fails, `run` never runs.
 *
 * When the connection is lost, postgres.js fails the transaction at once, but still sends its
 * commit or rollback once `run` settles. On a closed connection that throws where nothing can
 * catch it, which ends the process, or it goes out on the connection that replaces this one
 * and mixes up its answers; so `run` then never settles. A query sent after waiting for
 * something other than the last query can still hit this: don't wait for anything else in `run`.
 */
export async function asCollabServer<T>(
  sql: postgres.Sql,
  run: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  // postgres.js types `begin`'s result as UnwrapPromiseArray<T>; for a plain value it's T.
  let failed = false;
  const transaction = sql.begin(async (tx) => {
    try {
      // SET takes no parameters, so the name is spelled out; it must stay equal to SERVER_ROLE.
      await tx`set local role collab_server`;
      const result = await run(tx);
      return failed ? await never() : result;
    } catch (error) {
      if (failed || isConnectionLost(error)) return await never();
      throw error;
    }
  });
  transaction.catch(() => {
    failed = true;
  });
  return (await transaction) as T;
}

/**
 * Closed, or failed in the network (a reset or timeout, a system error with a `syscall`), when
 * postgres.js reports that before the close. Nothing else: the transaction fails by itself only
 * when its connection goes, and any other error must still roll back.
 */
function isConnectionLost(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return 'syscall' in error || ('code' in error && error.code === 'CONNECTION_CLOSED');
}

export class ServerRoleError extends Error {
  constructor(detail: string) {
    super(`Role check failed: ${detail}`);
    this.name = 'ServerRoleError';
  }
}

/** The startup check: queries through `asCollabServer` must run as collab_server. */
export async function checkServerRole(sql: postgres.Sql): Promise<void> {
  let actual: string | undefined;
  try {
    const [row] = await asCollabServer(
      sql,
      (tx) => tx<{ role: string }[]>`select current_user as role`,
    );
    actual = row?.role;
  } catch (error) {
    // The message only: a postgres error object can carry the connection options.
    throw new ServerRoleError(error instanceof Error ? error.message : String(error));
  }
  if (actual !== SERVER_ROLE) {
    throw new ServerRoleError(`queries run as ${actual ?? 'nobody'}, not ${SERVER_ROLE}`);
  }
}
