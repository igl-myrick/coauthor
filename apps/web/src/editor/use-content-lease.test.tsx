import 'fake-indexeddb/auto';
import { uuidv7, type Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  createContentManager,
  type ContentLease,
  type ContentManager,
} from '../content/content-manager';
import { createOutdatedStore } from '../content/outdated-store';
import { fakeContentManager } from '../test/fake-content';
import { memoryStorage, testDatabase } from '../test/render-app';
import { useContentLease } from './use-content-lease';

let db: LocalDatabase;
let userId: Uuid;

beforeEach(() => {
  db = testDatabase();
  userId = uuidv7();
});

afterEach(async () => {
  await db.delete();
});

test('goes from loading to loaded with the lease, waiting until the server answers', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(fake.manager, id, userId));
  expect(result.current.content.status).toBe('loading');
  expect(result.current.connection).toEqual({ kind: 'waiting' });
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  expect(fake.calls).toEqual([`acquire:${id}`]);
});

test('the connection follows the lease', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(fake.manager, id, userId));
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });

  act(() => {
    fake.setState(id, { kind: 'refused', reason: 'trashed' });
  });
  expect(result.current.connection).toEqual({ kind: 'refused', reason: 'trashed' });
});

test('setOnServer reaches the lease', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(fake.manager, id, userId));
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  act(() => {
    result.current.setOnServer();
  });
  expect(fake.onServerCalls).toEqual([id]);
});

test('unmounting releases the lease', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result, unmount } = renderHook(() => useContentLease(fake.manager, id, userId));
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  const state = result.current.content;
  if (state.status !== 'loaded') throw new Error('not loaded');

  unmount();
  // The release is deferred a microtask (so StrictMode's re-acquire comes first).
  await Promise.resolve();

  expect(fake.calls).toEqual([`acquire:${id}`, `release:${id}`]);
  // The fake closes on the last release, as the manager does with nothing left to send.
  expect(state.doc.isDestroyed).toBe(true);
});

test('a new document ID acquires anew and releases the old one', async () => {
  const fake = fakeContentManager(db);
  const first = uuidv7();
  const second = uuidv7();
  const { result, rerender } = renderHook(({ id }) => useContentLease(fake.manager, id, userId), {
    initialProps: { id: first },
  });
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  const before = result.current.content;
  if (before.status !== 'loaded') throw new Error('not loaded');

  rerender({ id: second });
  expect(result.current.content.status).toBe('loading');
  await waitFor(() => {
    const current = result.current.content;
    expect(current.status === 'loaded' && current.doc !== before.doc).toBe(true);
  });
  expect(fake.calls).toEqual([`acquire:${first}`, `acquire:${second}`, `release:${first}`]);
  expect(before.doc.isDestroyed).toBe(true);
});

test('fails when the content cannot load', async () => {
  const fake = fakeContentManager(db);
  db.close();
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(fake.manager, id, userId));
  await waitFor(() => {
    expect(result.current.content.status).toBe('failed');
  });
});

/** Records every lease a manager hands out. */
function recordLeases(manager: ContentManager): {
  manager: ContentManager;
  leases: ContentLease[];
} {
  const leases: ContentLease[] = [];
  return {
    manager: {
      ...manager,
      acquire(documentId, owner) {
        const lease = manager.acquire(documentId, owner);
        leases.push(lease);
        return lease;
      },
    },
    leases,
  };
}

test('under StrictMode the double mount reuses one entry and its doc', async () => {
  const fake = fakeContentManager(db);
  const { manager, leases } = recordLeases(fake.manager);
  const id = uuidv7();
  const { result } = renderHook(() => useContentLease(manager, id, userId), {
    wrapper: StrictMode,
  });
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  const state = result.current.content;
  if (state.status !== 'loaded') throw new Error('not loaded');
  // The first mount's release waits until the second has acquired, so the entry stays open.
  expect(fake.calls).toEqual([`acquire:${id}`, `acquire:${id}`, `release:${id}`]);
  expect(leases).toHaveLength(2);
  expect(leases[1]?.session.doc).toBe(leases[0]?.session.doc);
  expect(state.doc).toBe(leases[0]?.session.doc);
  expect(state.doc.isDestroyed).toBe(false);
  act(() => {
    fake.setState(id, { kind: 'offline' });
  });
  expect(result.current.connection).toEqual({ kind: 'offline' });
});

test('under StrictMode the real manager keeps the entry open across the double mount', async () => {
  // Never resumed, so nothing connects: no server is needed.
  const real = createContentManager({
    db,
    url: 'ws://127.0.0.1:1',
    getToken: () => Promise.resolve(null),
    outdated: createOutdatedStore({ storage: memoryStorage(), window: undefined }),
  });
  const { manager, leases } = recordLeases(real);
  const id = uuidv7();
  const { result, unmount } = renderHook(() => useContentLease(manager, id, userId), {
    wrapper: StrictMode,
  });
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  const state = result.current.content;
  if (state.status !== 'loaded') throw new Error('not loaded');
  expect(leases).toHaveLength(2);
  expect(leases[1]?.session.doc).toBe(leases[0]?.session.doc);
  expect(state.doc).toBe(leases[0]?.session.doc);
  expect(state.doc.isDestroyed).toBe(false);

  unmount();
  await waitFor(() => {
    expect(state.doc.isDestroyed).toBe(true);
  });
  real.closeAll();
});

test('hands out the lease’s presence once the content is loaded', async () => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const { result, rerender } = renderHook(() => useContentLease(fake.manager, id, userId));
  expect(result.current.presence).toBeNull();
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  const presence = result.current.presence;
  expect(presence?.getStates()).toBeInstanceOf(Map);
  rerender();
  expect(result.current.presence).toBe(presence);
});

test.each([
  ['', undefined],
  [' under StrictMode', StrictMode],
])('replaced content is loading, then another doc, never the closed one%s', async (_, wrapper) => {
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const onReplaced = vi.fn();
  const seen: string[] = [];
  const { result } = renderHook(
    () => {
      const lease = useContentLease(fake.manager, id, userId, onReplaced);
      const { content, comments } = lease;
      const closed =
        (content.status === 'loaded' && content.doc.isDestroyed) ||
        comments.doc?.isDestroyed === true;
      seen.push(closed ? 'closed' : content.status);
      return lease;
    },
    wrapper === undefined ? {} : { wrapper },
  );
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });
  const before = result.current.content;
  if (before.status !== 'loaded') throw new Error('not loaded');
  seen.length = 0;

  act(() => {
    fake.replace(id);
  });
  expect(before.doc.isDestroyed).toBe(true);
  expect(onReplaced).toHaveBeenCalledTimes(1);
  expect(result.current.content.status).toBe('loading');
  expect(result.current.connection).toEqual({ kind: 'waiting' });
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
    expect(result.current.comments.status).toBe('loaded');
  });

  const after = result.current.content;
  expect(after.status === 'loaded' && after.doc !== before.doc).toBe(true);
  expect(seen).not.toContain('closed');
});

test('content replaced while it is still loading is opened again, not failed', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const fake = fakeContentManager(db);
  const id = uuidv7();
  const seen: string[] = [];
  const { result } = renderHook(() => {
    const lease = useContentLease(fake.manager, id, userId);
    seen.push(lease.content.status);
    return lease;
  });

  act(() => {
    fake.replace(id);
  });
  await waitFor(() => {
    expect(result.current.content.status).toBe('loaded');
  });

  expect(seen).not.toContain('failed');
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
});
