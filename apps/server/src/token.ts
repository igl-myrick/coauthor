// Verifies Supabase access tokens against the project's published signing keys.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

/** The project's signing keys, fetched from its JWKS endpoint and cached. */
export function createKeys(supabaseUrl: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(`${supabaseUrl}/auth/v1/.well-known/jwks.json`));
}

/**
 * The signed-in user's ID, or null when the token is not a valid access token for this
 * project: bad signature, expired, wrong issuer or audience, no `sub`, or keys that can't
 * be fetched. Never throws.
 */
export async function verifyToken(
  token: string,
  keys: JWTVerifyGetKey,
  supabaseUrl: string,
): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer: `${supabaseUrl}/auth/v1`,
      audience: 'authenticated',
    });
    return typeof payload.sub === 'string' && payload.sub !== '' ? payload.sub : null;
  } catch {
    return null;
  }
}
