// The server's queries run as collab_server, whichever role it logs in as
// (docs/superpowers/specs/2026-12-11-collab-server-role-switch-design.md).
//
// The hosted shared pooler rejects custom roles' passwords, so the hosted server logs in as
// postgres. Each call runs in a transaction that first switches to collab_server; the role
// ends with the transaction, so a pooled connection never keeps it. A stopgap: it keeps our
// own code inside collab_server's three functions, not someone holding postgres's password.
import type postgres from 'postgres';

export const SERVER_ROLE = 'collab_server';

/** Runs `run` in a transaction as collab_server. If the switch fails, `run` never runs. */
export async function asCollabServer<T>(
  sql: postgres.Sql,
  run: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  // postgres.js types `begin`'s result as UnwrapPromiseArray<T>; for a plain value it's T.
  return (await sql.begin(async (tx) => {
    // SET takes no parameters, so the name is spelled out; it must stay equal to SERVER_ROLE.
    await tx`set local role collab_server`;
    return run(tx);
  })) as T;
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
