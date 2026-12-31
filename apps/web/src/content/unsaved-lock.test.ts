// The lock that tells other tabs a document has edits saved nowhere (refused edits, small fixes).
import { afterEach, expect, test, vi } from 'vitest';
import { createUnsavedLock } from './unsaved-lock';

/** Shared locks as `navigator.locks` gives them, granted at once or when `grant` is called. */
function fakeLocks(granted = true) {
  const held: string[] = [];
  let grant = () => {};
  const mayGrant = granted ? Promise.resolve() : new Promise<void>((resolve) => (grant = resolve));
  const request = vi.fn((name: string, _options: LockOptions, callback: () => Promise<void>) =>
    mayGrant.then(async () => {
      held.push(name);
      await callback();
      held.splice(held.indexOf(name), 1);
    }),
  );
  const query = () => Promise.resolve({ held: held.map((name) => ({ name })), pending: [] });
  const locks = { request, query } as unknown as Pick<LockManager, 'request' | 'query'>;
  return { locks, request, held, grant: () => grant() };
}

/** Lets a grant or a release go through. */
const settled = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => {
  vi.restoreAllMocks();
});

test('another tab sees it while there is something unsaved', async () => {
  const { locks, request } = fakeLocks();
  const here = createUnsavedLock(locks, 'x');
  const there = createUnsavedLock(locks, 'x');
  expect(await there.heldElsewhere()).toBe(false);

  here.update(true);
  await settled();
  expect(await there.heldElsewhere()).toBe(true);
  expect(request).toHaveBeenCalledExactlyOnceWith('x', { mode: 'shared' }, expect.any(Function));

  here.update(false);
  await settled();
  expect(await there.heldElsewhere()).toBe(false);
});

test("two tabs that both hold it don't wait for each other", async () => {
  const { locks, held } = fakeLocks();
  const here = createUnsavedLock(locks, 'x');
  const there = createUnsavedLock(locks, 'x');
  here.update(true);
  there.update(true);
  await settled();
  expect(held).toEqual(['x', 'x']);
  expect(await here.heldElsewhere()).toBe(false);
  expect(await there.heldElsewhere()).toBe(false);
});

test("one just let go here isn't taken for another tab's", async () => {
  const { locks, held } = fakeLocks();
  const lock = createUnsavedLock(locks, 'x');
  lock.update(true);
  await settled();
  lock.update(false);
  // The browser hasn't let go of it yet.
  expect(held).toEqual(['x']);
  expect(await lock.heldElsewhere()).toBe(false);
});

test('is asked for once, and again after it was let go', async () => {
  const { locks, request, held } = fakeLocks();
  const lock = createUnsavedLock(locks, 'x');
  lock.update(true);
  lock.update(true);
  expect(request).toHaveBeenCalledTimes(1);
  lock.update(false);
  lock.update(true);
  await settled();
  expect(request).toHaveBeenCalledTimes(2);
  expect(held).toEqual(['x']);
});

test("let go before it is granted, it isn't kept", async () => {
  const { locks, held, grant } = fakeLocks(false);
  const lock = createUnsavedLock(locks, 'x');
  lock.update(true);
  lock.update(false);
  grant();
  await settled();
  expect(held).toEqual([]);
});

test("another document's lock isn't this one", async () => {
  const { locks } = fakeLocks();
  createUnsavedLock(locks, 'y').update(true);
  await settled();
  expect(await createUnsavedLock(locks, 'x').heldElsewhere()).toBe(false);
});

test('without Web Locks nothing is held elsewhere', async () => {
  const lock = createUnsavedLock(undefined, 'x');
  lock.update(true);
  lock.update(false);
  expect(await lock.heldElsewhere()).toBe(false);
});

test('a request that fails is only a warning', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { locks, request } = fakeLocks();
  request.mockRejectedValue(new Error('no'));
  createUnsavedLock(locks, 'x').update(true);
  await settled();
  expect(warn).toHaveBeenCalledOnce();
});
