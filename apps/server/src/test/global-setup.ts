// Before the server's tests: local Supabase must be up with every migration applied.
// Turns on login for `collab_server` with a local-only password, and hands the local
// project's URL and keys to the tests.
import type { TestProject } from 'vitest/node';
import {
  ADMIN_DATABASE_URL,
  checkLocalDatabase,
  enableLocalLogin,
  localProject,
  serverDatabaseUrlFor,
} from './local-stack';

declare module 'vitest' {
  export interface ProvidedContext {
    supabaseUrl: string;
    anonKey: string;
    serviceRoleKey: string;
    adminDatabaseUrl: string;
    serverDatabaseUrl: string;
  }
}

export default async function setup(project: TestProject): Promise<void> {
  await checkLocalDatabase(ADMIN_DATABASE_URL);
  await enableLocalLogin(ADMIN_DATABASE_URL);
  const local = localProject();
  project.provide('adminDatabaseUrl', ADMIN_DATABASE_URL);
  project.provide('serverDatabaseUrl', serverDatabaseUrlFor(ADMIN_DATABASE_URL));
  project.provide('supabaseUrl', local.supabaseUrl);
  project.provide('anonKey', local.anonKey);
  project.provide('serviceRoleKey', local.serviceRoleKey);
}
