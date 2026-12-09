// The two users each run creates. Global setup puts them in the environment, which Playwright
// hands to every test worker.
export type TestUser = { email: string; password: string; displayName: string };
export type TestUsers = { ana: TestUser; ben: TestUser };

export const USERS_ENV = 'E2E_USERS';

export function readUsers(): TestUsers {
  const raw = process.env[USERS_ENV];
  if (raw === undefined) throw new Error(`${USERS_ENV} is not set: run through playwright test`);
  return JSON.parse(raw) as TestUsers;
}
