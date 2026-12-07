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
});
