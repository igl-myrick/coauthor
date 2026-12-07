import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { anonKey, createSignedInUser, supabaseUrl } from './test/local';
import { createKeys, verifyToken } from './token';

const issuer = `${supabaseUrl}/auth/v1`;

/** A key pair of our own, its public half as a local key set, and a signer for it. */
async function ownKeys() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'own', alg: 'ES256' };
  const sign = (claims: JWTPayload) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'own' }).sign(privateKey);
  return { keys: createLocalJWKSet({ keys: [jwk] }), sign };
}

describe('verifyToken', () => {
  const keys = createKeys(supabaseUrl);
  let user: { id: string; token: string };

  beforeAll(async () => {
    user = await createSignedInUser();
  });

  it('accepts a real local token', async () => {
    expect(await verifyToken(user.token, keys, supabaseUrl)).toBe(user.id);
  });

  it('refuses an expired token', async () => {
    const own = await ownKeys();
    const now = Math.floor(Date.now() / 1000);
    const token = await own.sign({
      sub: user.id,
      iss: issuer,
      aud: 'authenticated',
      iat: now - 7200,
      exp: now - 3600,
    });
    expect(await verifyToken(token, own.keys, supabaseUrl)).toBeNull();
  });

  it('refuses a token signed by another key', async () => {
    const own = await ownKeys();
    const token = await own.sign({ sub: user.id, iss: issuer, aud: 'authenticated' });
    // Valid against its own keys, so only the key makes the difference.
    expect(await verifyToken(token, own.keys, supabaseUrl)).toBe(user.id);
    expect(await verifyToken(token, keys, supabaseUrl)).toBeNull();
  });

  it('refuses the anon key', async () => {
    expect(await verifyToken(anonKey, keys, supabaseUrl)).toBeNull();
  });

  it('refuses a wrong issuer', async () => {
    const own = await ownKeys();
    const token = await own.sign({
      sub: user.id,
      iss: 'https://evil.example/auth/v1',
      aud: 'authenticated',
    });
    expect(await verifyToken(token, own.keys, supabaseUrl)).toBeNull();
  });

  it('refuses a wrong audience', async () => {
    const own = await ownKeys();
    const token = await own.sign({ sub: user.id, iss: issuer, aud: 'anon' });
    expect(await verifyToken(token, own.keys, supabaseUrl)).toBeNull();
  });

  it('refuses a token without sub', async () => {
    const own = await ownKeys();
    const token = await own.sign({ iss: issuer, aud: 'authenticated' });
    expect(await verifyToken(token, own.keys, supabaseUrl)).toBeNull();
  });

  it('refuses garbage', async () => {
    expect(await verifyToken('not-a-jwt', keys, supabaseUrl)).toBeNull();
    expect(await verifyToken('', keys, supabaseUrl)).toBeNull();
  });

  it('an unreachable JWKS refuses, not crashes', async () => {
    const unreachable = createKeys('http://127.0.0.1:1');
    expect(await verifyToken(user.token, unreachable, supabaseUrl)).toBeNull();
  });
});
