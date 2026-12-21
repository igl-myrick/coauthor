import { uuidv7 } from '@coauthor/shared';
import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { fakeSupabase } from '../test/fake-supabase';
import { CopyRefusedError, CopySaveError, makeCopy } from './make-copy';
import { useMakeCopy } from './use-make-copy';

vi.mock('./make-copy', async (original) => ({
  ...(await original<typeof import('./make-copy')>()),
  makeCopy: vi.fn(),
}));

const copied = uuidv7();
const document = { id: uuidv7(), title: 'Plan' } as DocumentRecord;
const db = {} as LocalDatabase;
const source = new Y.Doc();
let announce: ReturnType<typeof vi.fn<(text: string) => void>>;
let onCopied: ReturnType<typeof vi.fn<(id: string) => void>>;

beforeEach(() => {
  vi.mocked(makeCopy).mockReset();
  announce = vi.fn();
  onCopied = vi.fn();
});

/** A promise and the means to settle it, so a test decides when the copy finishes. */
function pending() {
  let resolve!: (id: string) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Chooses Make a copy and lets the copy settle. */
async function chooseAndSettle(copy: () => void) {
  act(copy);
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

function renderCopy(role: 'viewer' | null = 'viewer') {
  return renderHook(() =>
    useMakeCopy({
      db,
      supabase: fakeSupabase().client,
      document,
      source,
      role,
      announce,
      onCopied,
    }),
  );
}

test('goes to the copy, and says a copy is being made', async () => {
  vi.mocked(makeCopy).mockResolvedValue(copied);
  const { result } = renderCopy();
  await chooseAndSettle(result.current.copy);
  expect(announce).toHaveBeenCalledWith('Making a copy');
  const [options] = vi.mocked(makeCopy).mock.calls[0] ?? [];
  expect(options).toMatchObject({ db, sourceId: document.id, title: 'Plan', source });
  expect(onCopied).toHaveBeenCalledWith(copied);
});

test('is copying until the copy is made', async () => {
  const copy = pending();
  vi.mocked(makeCopy).mockReturnValue(copy.promise);
  const { result } = renderCopy();
  act(() => {
    result.current.copy();
  });
  expect(result.current.copying).toBe(true);
  await act(async () => {
    copy.resolve(copied);
    await copy.promise;
  });
  expect(result.current.copying).toBe(false);
});

test('starts one copy when chosen twice', async () => {
  const copy = pending();
  vi.mocked(makeCopy).mockReturnValue(copy.promise);
  const { result } = renderCopy();
  act(() => {
    result.current.copy();
    result.current.copy();
  });
  await act(async () => {
    copy.resolve(copied);
    await copy.promise;
  });
  expect(vi.mocked(makeCopy)).toHaveBeenCalledTimes(1);
  expect(onCopied).toHaveBeenCalledTimes(1);
});

test.each([
  ['viewer', 'The owner has turned off copying'],
  [null, 'You no longer have access to this document'],
] as const)('says why a refusal failed (role %s)', async (role, message) => {
  vi.mocked(makeCopy).mockRejectedValue(new CopyRefusedError());
  const { result } = renderCopy(role);
  await chooseAndSettle(result.current.copy);
  expect(result.current.failure).toBe(message);
  expect(onCopied).not.toHaveBeenCalled();
});

test('says to check the connection when the call fails', async () => {
  vi.mocked(makeCopy).mockRejectedValue(new Error('Failed to fetch'));
  const { result } = renderCopy();
  await chooseAndSettle(result.current.copy);
  expect(result.current.failure).toBe("Couldn't make a copy. Check your connection and try again.");
});

test('dismiss clears the failure, and so does the next copy', async () => {
  vi.mocked(makeCopy).mockRejectedValue(new Error('Failed to fetch'));
  const { result } = renderCopy();
  await chooseAndSettle(result.current.copy);
  act(() => {
    result.current.dismiss();
  });
  expect(result.current.failure).toBeNull();

  await chooseAndSettle(result.current.copy);
  const copy = pending();
  vi.mocked(makeCopy).mockReturnValue(copy.promise);
  act(() => {
    result.current.copy();
  });
  expect(result.current.failure).toBeNull();
});

test("doesn't go to the copy once the screen is gone", async () => {
  const copy = pending();
  vi.mocked(makeCopy).mockReturnValue(copy.promise);
  const { result, unmount } = renderCopy();
  act(() => {
    result.current.copy();
  });
  unmount();
  await act(async () => {
    copy.resolve(copied);
    await copy.promise;
  });
  expect(onCopied).not.toHaveBeenCalled();
});

test('does nothing before the content has loaded', () => {
  const { result } = renderHook(() =>
    useMakeCopy({
      db,
      supabase: fakeSupabase().client,
      document,
      source: null,
      role: 'viewer',
      announce,
      onCopied,
    }),
  );
  act(() => {
    result.current.copy();
  });
  expect(vi.mocked(makeCopy)).not.toHaveBeenCalled();
});

test("says so when the copy couldn't be saved on this device", async () => {
  vi.mocked(makeCopy).mockRejectedValue(new CopySaveError(new Error('QuotaExceededError')));
  const { result } = renderCopy();
  await chooseAndSettle(result.current.copy);
  expect(result.current.failure).toBe("Couldn't make a copy on this device.");
});
