import { expect, test } from 'vitest';
import { checkSigningKeys, SigningKeyCheckError } from './signing-keys';
import { startJwksServer } from './test/jwks-server';
import { supabaseUrl } from './test/local';

/** Runs `check` against a stand-in JWKS endpoint answering `status` and `body`. */
async function withJwks<T>(
  status: number,
  body: string | null,
  check: (base: string, paths: string[]) => Promise<T>,
): Promise<T> {
  const server = await startJwksServer(status, body);
  try {
    return await check(server.base, server.paths);
  } finally {
    await server.close();
  }
}

/** The check's failure reason, or a test failure if it didn't fail with one. */
async function reasonOf(run: Promise<number>): Promise<string> {
  const error = await run.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SigningKeyCheckError);
  const { reason, message } = error as SigningKeyCheckError;
  expect(message).toBe(`Signing key check failed: ${reason}`);
  return reason;
}

test('counts EC and RSA signing keys', async () => {
  const body = JSON.stringify({ keys: [{ kty: 'EC', use: 'sig' }, { kty: 'RSA' }] });
  expect(await withJwks(200, body, (base) => checkSigningKeys(base))).toBe(2);
});

test('ignores shared-secret and encryption keys', async () => {
  const body = JSON.stringify({
    keys: [{ kty: 'oct' }, { kty: 'EC', use: 'enc' }, { kty: 'OKP', use: 'sig' }],
  });
  expect(await withJwks(200, body, (base) => checkSigningKeys(base))).toBe(1);
});

test('requests the JWKS path, also when the URL ends in a slash', async () => {
  const paths = await withJwks(200, JSON.stringify({ keys: [{ kty: 'EC' }] }), async (base, p) => {
    await checkSigningKeys(`${base}/`);
    return p;
  });
  expect(paths).toEqual(['/auth/v1/.well-known/jwks.json']);
});

test.each([
  ['an empty list', 200, '{"keys":[]}', 'no signing keys'],
  ['only unusable keys', 200, '{"keys":[{"kty":"oct"}]}', 'no signing keys'],
  ['HTTP 500', 500, '{}', 'HTTP 500'],
  ['a non-JSON body', 200, '<html>', 'not a JSON key set'],
  ['keys not an array', 200, '{"keys":{}}', 'not a JSON key set'],
  ['a null body', 200, 'null', 'not a JSON key set'],
])('fails on %s', async (_name, status, body, expected) => {
  expect(await withJwks(status, body, (base) => reasonOf(checkSigningKeys(base)))).toBe(expected);
});

test('fails when nothing listens', async () => {
  expect(await reasonOf(checkSigningKeys('http://127.0.0.1:1'))).toBe('unreachable');
});

test('fails within the deadline when the server never answers', async () => {
  const started = Date.now();
  const reason = await withJwks(200, null, (base) =>
    reasonOf(checkSigningKeys(base, { timeoutMs: 100 })),
  );
  expect(reason).toBe('no answer within 0.1 s');
  expect(Date.now() - started).toBeLessThan(2000);
});

test('passes against local Supabase', async () => {
  expect(await checkSigningKeys(supabaseUrl)).toBeGreaterThanOrEqual(1);
});
