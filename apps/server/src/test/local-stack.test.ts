import { expect, test } from 'vitest';
import { createServer, type AddressInfo } from 'node:net';
import { assertPortFree, checkLocalDatabase, parseStatusEnv } from './local-stack';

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

test('assertPortFree names a port someone else holds on 127.0.0.1', async () => {
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
  const { port } = holder.address() as AddressInfo;
  try {
    await expect(assertPortFree(port)).rejects.toThrow(`Port ${port} is already in use`);
  } finally {
    holder.close();
  }
});

test('assertPortFree accepts a free port', async () => {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  await expect(assertPortFree(port)).resolves.toBeUndefined();
});
