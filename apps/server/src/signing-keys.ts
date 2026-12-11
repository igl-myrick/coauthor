// The startup check that the Supabase project publishes keys the server can verify access
// tokens with (task 3.2, docs/superpowers/specs/2026-12-10-hosted-supabase-design.md).
//
// It fetches the JWKS itself rather than through jose's createRemoteJWKSet (token.ts): jose
// fetches lazily, on the first token, and its errors don't tell an empty key set from a bad
// token, so a project with no asymmetric key would refuse every user with nothing logged.
//
// What it can't prove: Supabase lists a standby asymmetric key while the legacy shared
// secret still signs tokens, so a non-empty list doesn't show tokens are signed with these
// keys. The guided script has the maintainer confirm the current key in the dashboard.

/** Key types the server can verify with: the legacy shared secret (`oct`) isn't one. */
const SIGNING_KEY_TYPES = new Set(['EC', 'RSA', 'OKP']);

export class SigningKeyCheckError extends Error {
  constructor(readonly reason: string) {
    super(`Signing key check failed: ${reason}`);
    this.name = 'SigningKeyCheckError';
  }
}

function isSigningKey(key: unknown): boolean {
  if (typeof key !== 'object' || key === null) return false;
  const { kty, use } = key as { kty?: unknown; use?: unknown };
  return (
    typeof kty === 'string' && SIGNING_KEY_TYPES.has(kty) && (use === undefined || use === 'sig')
  );
}

/**
 * Resolves with the number of signing keys at the project's JWKS endpoint. Throws
 * `SigningKeyCheckError` when the endpoint can't be reached, doesn't answer within
 * `timeoutMs`, answers with anything but a JSON key set, or lists no signing key.
 */
export async function checkSigningKeys(
  supabaseUrl: string,
  { timeoutMs = 10_000 }: { timeoutMs?: number } = {},
): Promise<number> {
  const url = `${supabaseUrl.replace(/\/+$/, '')}/auth/v1/.well-known/jwks.json`;
  let body: unknown;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.status !== 200) throw new SigningKeyCheckError(`HTTP ${response.status}`);
    try {
      body = await response.json();
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') throw error;
      throw new SigningKeyCheckError('not a JSON key set');
    }
  } catch (error) {
    if (error instanceof SigningKeyCheckError) throw error;
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new SigningKeyCheckError(`no answer within ${timeoutMs / 1000} s`);
    }
    throw new SigningKeyCheckError('unreachable');
  }
  const keys: unknown =
    typeof body === 'object' && body !== null ? Reflect.get(body, 'keys') : null;
  if (!Array.isArray(keys)) throw new SigningKeyCheckError('not a JSON key set');
  const count = keys.filter(isSigningKey).length;
  if (count === 0) throw new SigningKeyCheckError('no signing keys');
  return count;
}
