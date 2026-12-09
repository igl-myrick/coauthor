import { expect, test } from 'vitest';
import { enableLocalLogin } from './local-login';

test('turning on the local login refuses a database that is not local', async () => {
  await expect(
    enableLocalLogin('postgresql://postgres:x@db.example.com:5432/postgres'),
  ).rejects.toThrow('Refusing to change collab_server outside local Supabase');
});
