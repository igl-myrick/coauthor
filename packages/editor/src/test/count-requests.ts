import { vi } from 'vitest';

/**
 * Runs `work` and returns how many requests it made of IndexedDB, each step of a cursor included.
 * WebKit can take about 15 ms for every one, however little it reads, so what grows with the
 * number of documents must not make more of them.
 */
export async function countRequests(work: () => Promise<unknown>): Promise<number> {
  let count = 0;
  const spies = [];
  for (const { prototype } of [IDBObjectStore, IDBIndex, IDBCursor]) {
    for (const name of REQUESTS) {
      if (!Object.hasOwn(prototype, name)) continue;
      const methods = prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
      const original = methods[name];
      if (original === undefined) continue;
      spies.push(
        vi.spyOn(methods, name).mockImplementation(function (this: unknown, ...args) {
          count += 1;
          return original.apply(this, args);
        }),
      );
    }
  }
  try {
    await work();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return count;
}

const REQUESTS = [
  'get',
  'getKey',
  'getAll',
  'getAllKeys',
  'getAllRecords',
  'count',
  'openCursor',
  'openKeyCursor',
  'continue',
  'continuePrimaryKey',
  'advance',
];
