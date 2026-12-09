import { useLiveQuery } from 'dexie-react-hooks';

/**
 * `useLiveQuery` for a read about one thing, such as one document: `undefined` until the result
 * belongs to the current `key`. `useLiveQuery` keeps its last result while a new query runs,
 * so without this a hook would briefly hand out the previous key's result (another document's
 * row, role or collaborators). The query re-runs when `key` or `deps` change.
 */
export function useKeyedLiveQuery<K, T>(
  key: K,
  query: () => Promise<T>,
  deps: readonly unknown[],
): T | undefined {
  const result = useLiveQuery(async () => ({ key, value: await query() }), [key, ...deps]);
  return result !== undefined && Object.is(result.key, key) ? result.value : undefined;
}
