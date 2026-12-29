import 'fake-indexeddb/auto';
import {
  bindUser,
  createDocument,
  signedInUserId,
  UnsyncedChangesError,
  UserChangedError,
  type LocalDatabase,
} from '@coauthor/sync';
import { uuidv7, type Uuid } from '@coauthor/shared';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ContentManager } from '../content/content-manager';
import { fakeSupabase } from '../test/fake-supabase';
import { testDatabase } from '../test/render-app';
import { putDocument } from '../test/seed';
import { signOut, startAuthSession, type AuthSessionEvents } from './session';

let db: LocalDatabase;
let supabase: ReturnType<typeof fakeSupabase>;
let events: { [K in keyof AuthSessionEvents]: ReturnType<typeof vi.fn<AuthSessionEvents[K]>> };
let stop: () => void;

beforeEach(() => {
  db = testDatabase();
  supabase = fakeSupabase();
  events = {
    onSignedIn: vi.fn(),
    onSignInFailed: vi.fn(),
    onSessionEnded: vi.fn(),
    onInvitesAccepted: vi.fn(),
    onError: vi.fn(),
  };
  stop = startAuthSession(supabase.client, db, events);
});

afterEach(async () => {
  stop();
  await db.delete();
});

describe('startAuthSession', () => {
  test('a sign-in binds the user and accepts their pending invites', async () => {
    const userId = uuidv7();

    supabase.emit('SIGNED_IN', userId);

    await vi.waitFor(() => {
      expect(events.onSignedIn).toHaveBeenCalledWith(userId);
    });
    expect(await signedInUserId(db)).toBe(userId);
    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith('accept_pending_invites');
    });
  });

  test('a restored session binds the user and accepts invites once per load', async () => {
    const userId = uuidv7();

    supabase.emit('INITIAL_SESSION', userId);
    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledTimes(1);
    });
    supabase.emit('INITIAL_SESSION', userId);
    await vi.waitFor(() => {
      expect(events.onSignedIn).toHaveBeenCalledTimes(2);
    });

    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(await signedInUserId(db)).toBe(userId);
  });

  test('signing in again after signing out accepts invites again', async () => {
    const userId = uuidv7();
    supabase.emit('SIGNED_IN', userId);
    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledTimes(1);
    });
    await signOut(supabase.client, db, recordingContent().content, userId);

    supabase.emit('SIGNED_IN', userId);

    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledTimes(2);
    });
  });

  // Supabase re-sends SIGNED_IN for a session it already has, e.g. when a tab regains focus.
  test('SIGNED_IN again for the signed-in user does not accept invites again', async () => {
    const userId = uuidv7();
    supabase.emit('SIGNED_IN', userId);
    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledTimes(1);
    });

    supabase.emit('SIGNED_IN', userId);
    await vi.waitFor(() => {
      expect(events.onSignedIn).toHaveBeenCalledTimes(2);
    });

    expect(supabase.rpc).toHaveBeenCalledTimes(1);
  });

  test('a restored session for a user already on this device accepts invites once per load', async () => {
    const userId = uuidv7();
    await bindUser(db, userId);

    supabase.emit('INITIAL_SESSION', userId);

    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledTimes(1);
    });
  });

  test('a failed invite call is reported and retried on the next session event', async () => {
    const userId = uuidv7();
    const failure = new Error('offline');
    supabase.rpc.mockResolvedValueOnce({ data: 0, error: failure });

    supabase.emit('INITIAL_SESSION', userId);
    await vi.waitFor(() => {
      expect(events.onError).toHaveBeenCalledWith(failure);
    });
    supabase.emit('INITIAL_SESSION', userId);

    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledTimes(2);
    });
  });

  test('accepted invites are reported', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: 2, error: null });

    supabase.emit('SIGNED_IN', uuidv7());

    await vi.waitFor(() => {
      expect(events.onInvitesAccepted).toHaveBeenCalledTimes(1);
    });
    expect(events.onInvitesAccepted).toHaveBeenCalledWith(2);
  });

  test.each([
    ['no accepted invites', { data: 0, error: null }],
    ['a failed call', { data: 0, error: new Error('offline') }],
  ])('%s: nothing is reported as accepted', async (_, answer) => {
    supabase.rpc.mockResolvedValueOnce(answer);

    supabase.emit('SIGNED_IN', uuidv7());

    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledTimes(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events.onInvitesAccepted).not.toHaveBeenCalled();
  });

  test('a session that ends on its own keeps the signed-in user and their data', async () => {
    const userId = uuidv7();
    await bindUser(db, userId);
    await createDocument(db, { title: 'Draft' });

    supabase.emit('SIGNED_OUT', null);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(await signedInUserId(db)).toBe(userId);
    expect(await db.documents.count()).toBe(1);
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });

  test.each(['SIGNED_OUT', 'INITIAL_SESSION'] as const)(
    '%s with no session reports that the session ended',
    (event) => {
      supabase.emit(event, null);

      expect(events.onSessionEnded).toHaveBeenCalledTimes(1);
      expect(events.onSignedIn).not.toHaveBeenCalled();
    },
  );

  test("another account's sign-in is undone while this device has unsynced changes", async () => {
    const previous = uuidv7();
    await bindUser(db, previous);
    await createDocument(db, { title: 'Draft' });

    supabase.emit('SIGNED_IN', uuidv7());

    await vi.waitFor(() => {
      expect(events.onSignInFailed).toHaveBeenCalledWith(
        { kind: 'unsynced-changes', count: 1 },
        expect.any(UnsyncedChangesError),
      );
    });
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(await signedInUserId(db)).toBe(previous);
    expect(await db.documents.count()).toBe(1);
    expect(events.onSignedIn).not.toHaveBeenCalled();
  });

  test('a session the local database cannot take is reported as a failed sign-in', async () => {
    db.close();

    supabase.emit('SIGNED_IN', uuidv7());

    await vi.waitFor(() => {
      expect(events.onSignInFailed).toHaveBeenCalledWith({ kind: 'failed' }, expect.anything());
    });
    expect(events.onSignedIn).not.toHaveBeenCalled();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

/** The user was shown the document, with nothing set aside or refused. */
const agreed = (documentId: Uuid) => ({ documentId, setAside: false, refused: false });

/** Stands in for the content manager; `calls` records what `signOut` asked of it, in order. */
function recordingContent(unsaved: () => Uuid[] = () => []) {
  const calls: string[] = [];
  const content: Pick<ContentManager, 'pause' | 'resume' | 'closeAll' | 'unsavedDocuments'> = {
    unsavedDocuments: unsaved,
    pause: () => {
      calls.push('pause');
    },
    resume: (userId) => {
      calls.push(`resume:${userId}`);
    },
    closeAll: () => {
      calls.push('closeAll');
    },
  };
  return { content, calls };
}

describe('signOut', () => {
  test('pauses the connections, clears local data, closes every document and ends the session', async () => {
    const userId = uuidv7();
    await bindUser(db, userId);
    const { content, calls } = recordingContent();

    await signOut(supabase.client, db, content, userId);

    expect(await signedInUserId(db)).toBeUndefined();
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(calls).toEqual(['pause', 'closeAll']);
  });

  test('refuses while changes are unsynced, keeping the data, the session and the connections', async () => {
    const userId = uuidv7();
    await bindUser(db, userId);
    await createDocument(db, { title: 'Draft' });
    const { content, calls } = recordingContent();

    await expect(signOut(supabase.client, db, content, userId)).rejects.toBeInstanceOf(
      UnsyncedChangesError,
    );

    expect(await signedInUserId(db)).toBe(userId);
    expect(await db.documents.count()).toBe(1);
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(calls).toEqual(['pause', `resume:${userId}`]);
  });

  test('refuses while an open document has edits that failed to save', async () => {
    const userId = uuidv7();
    await bindUser(db, userId);
    const { id } = await putDocument(db);
    const { content, calls } = recordingContent(() => [id]);

    await expect(signOut(supabase.client, db, content, userId)).rejects.toBeInstanceOf(
      UnsyncedChangesError,
    );
    expect(await db.documents.count()).toBe(1);
    expect(calls).toEqual(['pause', `resume:${userId}`]);

    await signOut(supabase.client, db, content, userId, { agreed: [agreed(id)] });
    expect(await db.documents.count()).toBe(0);
  });

  test('clears the documents the user confirmed', async () => {
    const userId = uuidv7();
    await bindUser(db, userId);
    const id = await createDocument(db, { title: 'Draft' });
    const { content, calls } = recordingContent();

    await signOut(supabase.client, db, content, userId, { agreed: [agreed(id)] });

    expect(await db.documents.count()).toBe(0);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(calls).toEqual(['pause', 'closeAll']);
  });

  test("another tab switched accounts: the new one's data and session are left alone", async () => {
    const current = uuidv7();
    await bindUser(db, current);
    const id = await createDocument(db, { title: 'Theirs' });
    const { content, calls } = recordingContent();

    await expect(
      signOut(supabase.client, db, content, uuidv7(), { agreed: [agreed(id)] }),
    ).rejects.toBeInstanceOf(UserChangedError);

    expect(await signedInUserId(db)).toBe(current);
    expect(await db.documents.count()).toBe(1);
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(calls).toEqual(['pause', `resume:${current}`]);
  });

  test('another tab already signed out: this one finishes signing out', async () => {
    const { content, calls } = recordingContent();

    await signOut(supabase.client, db, content, uuidv7(), { agreed: [agreed(uuidv7())] });

    expect(calls).toEqual(['pause', 'closeAll']);
  });

  test('a clear that fails for another reason resumes the connections too', async () => {
    const userId = uuidv7();
    await bindUser(db, userId);
    const { content, calls } = recordingContent();
    db.close();

    await expect(signOut(supabase.client, db, content, userId)).rejects.toMatchObject({
      name: 'DatabaseClosedError',
    });

    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(calls).toEqual(['pause', `resume:${userId}`]);
  });
});
