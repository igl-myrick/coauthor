// Before the end-to-end tests: local Supabase up and migrated, the `collab_server` login on,
// two fresh users, and the collab server running in-process on its e2e port.
import { randomBytes } from 'node:crypto';
import { createCollabServer } from '@coauthor/server';
import {
  ADMIN_DATABASE_URL,
  assertPortFree,
  checkLocalDatabase,
  createConfirmedUser,
  enableLocalLogin,
  localProject,
  serverDatabaseUrlFor,
} from '@coauthor/server/local-stack';
import { E2E_COLLAB_PORT } from './ports';
import { USERS_ENV, type TestUser, type TestUsers } from './users';

async function newUser(displayName: string): Promise<TestUser> {
  const user = {
    email: `e2e-${randomBytes(6).toString('hex')}@example.com`,
    password: randomBytes(18).toString('base64url'),
    displayName,
  };
  await createConfirmedUser(localProject(), user);
  return user;
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  await checkLocalDatabase(ADMIN_DATABASE_URL);
  await enableLocalLogin(ADMIN_DATABASE_URL);
  const users: TestUsers = { ana: await newUser('Ana E2E'), ben: await newUser('Ben E2E') };
  process.env[USERS_ENV] = JSON.stringify(users);

  await assertPortFree(E2E_COLLAB_PORT);
  const server = createCollabServer({
    databaseUrl: serverDatabaseUrlFor(ADMIN_DATABASE_URL),
    supabaseUrl: localProject().supabaseUrl,
    port: E2E_COLLAB_PORT,
    debounce: 0,
    maxDebounce: 0,
  });
  await server.listen();
  return () => server.destroy();
}
