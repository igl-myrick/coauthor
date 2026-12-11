import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { expect, test } from 'vitest';
import { newCollabPassword, scramVerifier } from './collab-password';
import { adminSql, serverDatabaseUrl } from './test/local';

test('a new password is 48 hex digits, so a connection string needs no encoding', () => {
  expect(newCollabPassword()).toMatch(/^[0-9a-f]{48}$/);
  expect(newCollabPassword()).not.toBe(newCollabPassword());
});

test('the verifier has the SCRAM-SHA-256 shape and does not contain the password', () => {
  const password = newCollabPassword();
  const verifier = scramVerifier(password);
  expect(verifier).toMatch(
    /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/,
  );
  expect(verifier).not.toContain(password);
});

// The proof that matters: Postgres stores the verifier as given and accepts the password.
test('Postgres accepts the password after the role is given only its verifier', async () => {
  const password = newCollabPassword();
  const role = `scram_probe_${Date.now()}`;
  await adminSql.unsafe(`create role ${role} login password '${scramVerifier(password)}'`);
  const url = new URL(serverDatabaseUrl);
  url.username = role;
  url.password = password;
  const sql = postgres(url.toString(), { max: 1, connect_timeout: 5, onnotice: () => {} });
  try {
    const [row] = await sql<[{ ok: number }]>`select 1 as ok`;
    expect(row?.ok).toBe(1);
  } finally {
    await sql.end({ timeout: 1 });
    await adminSql.unsafe(`drop role ${role}`);
  }
});

test('run directly, it prints the password and a statement carrying only the verifier', () => {
  const file = fileURLToPath(new URL('./collab-password.ts', import.meta.url));
  const output = execFileSync(process.execPath, [file], { encoding: 'utf8' });
  const password = /^password: ([0-9a-f]{48})$/m.exec(output)?.[1];
  const statement = /^alter role collab_server login password '(SCRAM-SHA-256\$[^']+)';$/m.exec(
    output,
  );
  expect(password).toBeDefined();
  expect(statement).not.toBeNull();
  expect(statement?.[0]).not.toContain(password);
});
