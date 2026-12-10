import { describe, expect, it } from 'vitest';
import { configFromEnv } from './config';

const base = { DATABASE_URL: 'postgresql://x@h/db', SUPABASE_URL: 'http://127.0.0.1:54321' };

describe('configFromEnv', () => {
  it('reads the variables, with port 1234 by default', () => {
    expect(configFromEnv(base)).toEqual({
      databaseUrl: base.DATABASE_URL,
      supabaseUrl: base.SUPABASE_URL,
      port: 1234,
    });
  });

  // Token verification builds the issuer from this URL; `…co/` would expect `…co//auth/v1`
  // and refuse every token while the signing key check passed.
  it('drops trailing slashes from SUPABASE_URL', () => {
    const config = configFromEnv({ ...base, SUPABASE_URL: 'https://abc.supabase.co//' });
    expect(config.supabaseUrl).toBe('https://abc.supabase.co');
  });

  it('reads PORT, including 0', () => {
    expect(configFromEnv({ ...base, PORT: '0' }).port).toBe(0);
    expect(configFromEnv({ ...base, PORT: '8080' }).port).toBe(8080);
    // An empty variable counts as unset, as for the others.
    expect(configFromEnv({ ...base, PORT: '' }).port).toBe(1234);
  });

  it('names every missing variable', () => {
    expect(() => configFromEnv({})).toThrow(/DATABASE_URL.*SUPABASE_URL/);
  });

  it('treats an empty variable as missing', () => {
    expect(() => configFromEnv({ ...base, SUPABASE_URL: '' })).toThrow(/SUPABASE_URL/);
  });

  it.each(['abc', '1.5', '-1', '65536', ' 80', '0x50'])('rejects PORT %j', (port) => {
    expect(() => configFromEnv({ ...base, PORT: port })).toThrow(/PORT/);
  });

  it('leaves the pool size to the default when DATABASE_POOL_MAX is unset or empty', () => {
    expect(configFromEnv(base)).not.toHaveProperty('databasePoolMax');
    expect(configFromEnv({ ...base, DATABASE_POOL_MAX: '' })).not.toHaveProperty('databasePoolMax');
  });

  it('reads DATABASE_POOL_MAX', () => {
    expect(configFromEnv({ ...base, DATABASE_POOL_MAX: '3' }).databasePoolMax).toBe(3);
  });

  it.each(['0', 'abc', '1.5', '-1', '101'])('rejects DATABASE_POOL_MAX %j', (max) => {
    expect(() => configFromEnv({ ...base, DATABASE_POOL_MAX: max })).toThrow(/DATABASE_POOL_MAX/);
  });
});
