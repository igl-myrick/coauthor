import postgres from 'postgres';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkDatabase, DatabaseCheckError } from './database-check';
import { serverDatabaseUrl } from './test/local';

const open: postgres.Sql[] = [];

function client(url: string): postgres.Sql {
  const sql = postgres(url, { max: 1, connect_timeout: 5, onnotice: () => {} });
  open.push(sql);
  return sql;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(open.splice(0).map((sql) => sql.end({ timeout: 1 })));
});

/** `serverDatabaseUrl` with its password replaced. */
function withPassword(url: string, password: string): string {
  const parsed = new URL(url);
  parsed.password = password;
  return parsed.toString();
}

async function failure(promise: Promise<unknown>): Promise<DatabaseCheckError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DatabaseCheckError);
  return error as DatabaseCheckError;
}

describe('checkDatabase', () => {
  it('passes against the local database', async () => {
    await expect(checkDatabase(client(serverDatabaseUrl))).resolves.toBeUndefined();
  });

  it('fails at connect, quickly, without the password', async () => {
    const started = Date.now();
    const error = await failure(
      checkDatabase(client('postgresql://collab_server:check-secret-pw@127.0.0.1:1/postgres')),
    );
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(error.step).toBe('connect');
    expect(error.message).toMatch(/^Database check failed at connect: /);
    expect(error.message).not.toContain('check-secret-pw');
    expect(JSON.stringify(error.cause)).not.toContain('check-secret-pw');
  });

  it('fails at connect on a wrong password, without it', async () => {
    const error = await failure(
      checkDatabase(client(withPassword(serverDatabaseUrl, 'wrong-secret-pw'))),
    );
    expect(error.step).toBe('connect');
    expect(error.message).not.toContain('wrong-secret-pw');
    expect(JSON.stringify(error.cause)).not.toContain('wrong-secret-pw');
  });

  it('times out when the notification never arrives', async () => {
    const sql = client(serverDatabaseUrl);
    // A NOTIFY that is never sent: the payload can't arrive, as when a pooler drops it.
    vi.spyOn(sql, 'notify').mockImplementation(
      () => Promise.resolve([]) as unknown as ReturnType<postgres.Sql['notify']>,
    );
    const error = await failure(checkDatabase(sql, { timeoutMs: 50 }));
    expect(error.step).toBe('timeout');
  });

  it('fails within the deadline when LISTEN never answers', async () => {
    const sql = client(serverDatabaseUrl);
    // A pooler that accepts the connection but stalls on LISTEN.
    vi.spyOn(sql, 'listen').mockImplementation(
      () => new Promise(() => {}) as unknown as ReturnType<postgres.Sql['listen']>,
    );
    const started = Date.now();
    const error = await failure(checkDatabase(sql, { timeoutMs: 100 }));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(error.step).toBe('listen');
  });

  it('fails within the deadline when NOTIFY never answers, even if UNLISTEN stalls too', async () => {
    const sql = client(serverDatabaseUrl);
    vi.spyOn(sql, 'notify').mockImplementation(
      () => new Promise(() => {}) as unknown as ReturnType<postgres.Sql['notify']>,
    );
    const listen = sql.listen.bind(sql);
    vi.spyOn(sql, 'listen').mockImplementation(
      async (...args: Parameters<postgres.Sql['listen']>) => {
        const listener = await listen(...args);
        return { ...listener, unlisten: () => new Promise<void>(() => {}) };
      },
    );
    const started = Date.now();
    const error = await failure(checkDatabase(sql, { timeoutMs: 100 }));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(error.step).toBe('notify');
  });
});
