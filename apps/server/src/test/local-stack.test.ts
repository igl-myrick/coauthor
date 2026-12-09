import { expect, test } from 'vitest';
import { checkLocalDatabase, parseStatusEnv } from './local-stack';

test('parseStatusEnv reads the four values', () => {
  const output = [
    'API_URL="http://127.0.0.1:54321"',
    'ANON_KEY="a"',
    'PUBLISHABLE_KEY="p"',
    'SERVICE_ROLE_KEY="s"',
  ].join('\n');
  expect(parseStatusEnv(output)).toEqual({
    supabaseUrl: 'http://127.0.0.1:54321',
    anonKey: 'a',
    publishableKey: 'p',
    serviceRoleKey: 's',
  });
});

test('parseStatusEnv refuses output without the publishable key', () => {
  const output = 'API_URL="http://127.0.0.1:54321"\nANON_KEY="a"\nSERVICE_ROLE_KEY="s"';
  expect(() => parseStatusEnv(output)).toThrow(
    'Could not read the local project keys from `supabase status`.',
  );
});

test('checkLocalDatabase names the fix when Postgres is unreachable', async () => {
  await expect(
    checkLocalDatabase('postgresql://postgres:postgres@127.0.0.1:1/postgres'),
  ).rejects.toThrow('Local Supabase is not running. Run: pnpm supabase start');
});
