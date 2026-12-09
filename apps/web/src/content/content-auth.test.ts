import { uuidv7, type Uuid } from '@coauthor/shared';
import type { Session } from '@supabase/supabase-js';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fakeSupabase } from '../test/fake-supabase';
import { wireContentAuth, type ContentAuth } from './content-auth';
import type { ContentManager } from './content-manager';

let supabase: ReturnType<typeof fakeSupabase>;
let calls: string[];
let getToken: () => Promise<string | null>;
let auth: ContentAuth<Pick<ContentManager, 'pause' | 'resume'>>;

const userA: Uuid = uuidv7();
const userB: Uuid = uuidv7();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  supabase = fakeSupabase();
  calls = [];
  auth = wireContentAuth(supabase.client, (tokenSource) => {
    getToken = tokenSource;
    return {
      pause: () => {
        calls.push('pause');
      },
      resume: (userId) => {
        calls.push(`resume:${userId}`);
      },
    };
  });
});

afterEach(() => {
  auth.stop();
});

/** Makes Supabase's current session belong to `userId`, with a token naming them. */
function sessionOf(userId: Uuid | null) {
  const session =
    userId === null ? null : ({ user: { id: userId }, access_token: `token-${userId}` } as Session);
  supabase.auth.getSession.mockResolvedValue({ data: { session }, error: null });
}

test('the manager is built with the token source and handed back', () => {
  expect(typeof getToken).toBe('function');
  expect(auth.content).toBeDefined();
});

test("the token is the session's while it belongs to the device's user", async () => {
  auth.onSignedIn(userA);
  sessionOf(userA);

  expect(await getToken()).toBe(`token-${userA}`);
});

test('no token before the device has a user, even with a session', async () => {
  sessionOf(userA);

  expect(await getToken()).toBeNull();
});

// Another tab signed in as B: B's session is here before this tab has bound B.
test("another user's session gives no token for the device's user's documents", async () => {
  auth.onSignedIn(userA);
  sessionOf(userB);

  expect(await getToken()).toBeNull();
});

test('no token without a session', async () => {
  auth.onSignedIn(userA);
  sessionOf(null);

  expect(await getToken()).toBeNull();
});

test('a sign-in resumes for that user; a session ending pauses', () => {
  auth.onSignedIn(userA);
  auth.onSessionEnded();

  expect(calls).toEqual([`resume:${userA}`, 'pause']);
});

test("a refreshed token for the device's user resumes it", async () => {
  auth.onSignedIn(userA);
  calls.length = 0;

  supabase.emit('TOKEN_REFRESHED', userA);
  await sleep(10);

  expect(calls).toEqual([`resume:${userA}`]);
});

test("a refreshed token for a user the device isn't bound to resumes nothing", async () => {
  // Before any sign-in (a refresh ahead of INITIAL_SESSION) and for another user.
  supabase.emit('TOKEN_REFRESHED', userB);
  await sleep(10);
  expect(calls).toEqual([]);

  auth.onSignedIn(userA);
  calls.length = 0;
  supabase.emit('TOKEN_REFRESHED', userB);
  await sleep(10);
  expect(calls).toEqual([]);
});

test('stop ends the refresh wiring', async () => {
  auth.onSignedIn(userA);
  calls.length = 0;
  auth.stop();

  supabase.emit('TOKEN_REFRESHED', userA);
  await sleep(10);

  expect(calls).toEqual([]);
});
