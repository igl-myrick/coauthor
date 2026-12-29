// When an open document's docs are reset, and tried again (refused edits design, §2).
import type { DocumentKind } from '@coauthor/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRefusalWatch } from './refusal-watch';
import type { ResetOutcome } from './reset-refused';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const RETRY_MS = 30_000;

/** A watch over docs whose state, role and resets the test decides. */
function watching() {
  const refused = new Set<DocumentKind>();
  const waiting = new Set<DocumentKind>();
  const roles = new Map<DocumentKind, (lowered: boolean) => void>();
  const resets: { kind: DocumentKind; finish: (outcome: ResetOutcome) => Promise<void> }[] = [];
  const watch = createRefusalWatch({
    mayBeRefused: (kind) => refused.has(kind),
    mayStart: (kind) => !waiting.has(kind),
    watchRole(kind, onRole) {
      roles.set(kind, onRole);
      return () => {
        roles.delete(kind);
      };
    },
    reset: (kind) =>
      new Promise((resolve) => {
        resets.push({
          kind,
          finish: async (outcome) => {
            resolve(outcome);
            await vi.advanceTimersByTimeAsync(0);
          },
        });
      }),
    retryMs: RETRY_MS,
  });
  return {
    watch,
    refused,
    waiting,
    /** The role on this device, told to whoever watches it for `kind`. */
    role: (kind: DocumentKind, lowered: boolean) => roles.get(kind)?.(lowered),
    watched: () => [...roles.keys()],
    resets,
    kinds: () => resets.map(({ kind }) => kind),
  };
}

/** One whose content reset has just failed. */
async function failedOnce() {
  const all = watching();
  all.refused.add('content');
  all.watch.check();
  all.role('content', true);
  await all.resets[0]?.finish('failed');
  expect(all.kinds()).toEqual(['content']);
  return all;
}

test('watches the role only while something may be refused, and resets once it is lowered', () => {
  const { watch, refused, role, watched, kinds } = watching();
  watch.check();
  expect(watched()).toEqual([]);

  refused.add('content');
  watch.check();
  expect(watched()).toEqual(['content']);
  role('content', false);
  expect(kinds()).toEqual([]);
  role('content', true);
  expect(kinds()).toEqual(['content']);

  refused.clear();
  watch.check();
  expect(watched()).toEqual([]);
});

test('one reset at a time, content first', async () => {
  const { watch, refused, waiting, role, resets, kinds } = watching();
  refused.add('content').add('comments');
  waiting.add('content').add('comments');
  watch.check();
  role('comments', true);
  role('content', true);
  expect(kinds()).toEqual([]);

  waiting.clear();
  watch.check();
  expect(kinds()).toEqual(['content']);
  await resets[0]?.finish('not-now');
  expect(kinds()).toEqual(['content', 'comments']);
});

test('a role that changes during a reset brings another', async () => {
  const { watch, refused, role, resets, kinds } = watching();
  refused.add('content');
  watch.check();
  role('content', true);
  role('content', true);
  expect(kinds()).toEqual(['content']);
  await resets[0]?.finish('not-now');
  expect(kinds()).toEqual(['content', 'content']);
});

test('a failed reset is tried again after the delay, for as long as it fails', async () => {
  const { resets, kinds } = await failedOnce();
  await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
  expect(kinds()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(kinds()).toHaveLength(2);
  await resets[1]?.finish('failed');
  await vi.advanceTimersByTimeAsync(RETRY_MS);
  expect(kinds()).toHaveLength(3);
  await resets[2]?.finish('not-now');
  expect(vi.getTimerCount()).toBe(0);
});

test.each<[string, (all: Awaited<ReturnType<typeof failedOnce>>) => void]>([
  [
    'the refusal ends',
    ({ refused, watch }) => {
      refused.clear();
      watch.check();
    },
  ],
  ['the role is raised', ({ role }) => role('content', false)],
  ['the document closes', ({ watch }) => watch.stop()],
])('a failed reset is not tried again once %s', async (_, end) => {
  const all = await failedOnce();
  expect(vi.getTimerCount()).toBe(1);
  end(all);
  expect(vi.getTimerCount()).toBe(0);
});

test('a reset that starts another way ends the wait for the next try', async () => {
  const { role, kinds } = await failedOnce();
  role('content', true);
  expect(kinds()).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});

test('a refusal that ends during a reset leaves nothing to try again', async () => {
  const { watch, refused, role, resets } = watching();
  refused.add('content');
  watch.check();
  role('content', true);
  refused.clear();
  watch.check();
  await resets[0]?.finish('failed');
  expect(vi.getTimerCount()).toBe(0);
});

test('a reset asked for joins one in progress, or waits for its turn', async () => {
  const { watch, refused, role, resets, kinds } = watching();
  refused.add('content');
  watch.check();
  role('content', true);
  const same = watch.reset('content');
  const next = watch.reset('comments');
  expect(kinds()).toEqual(['content']);

  await resets[0]?.finish('not-now');
  expect(await same).toBe('not-now');
  expect(kinds()).toEqual(['content', 'comments']);
  await resets[1]?.finish('failed');
  expect(await next).toBe('failed');
  // Whoever asked tries again: nothing here watches the comments.
  expect(vi.getTimerCount()).toBe(0);
});
