import type { Placement, Thread } from '@coauthor/editor/comments';

/** Threads as the margin, the panel and the sheet list them (comments design, 4.10c). */
export type ArrangedThreads = {
  /** Unresolved, on the page: in document order, the oldest first where they start together. */
  open: Thread[];
  /** Unresolved, their text gone; under "Text no longer in the document". */
  detached: Thread[];
  /** Unresolved, about text this device hasn't received; under "Waiting for this text to sync". */
  waiting: Thread[];
  /** Shown only under Resolved, the most recently resolved first. */
  resolved: Thread[];
};

/**
 * Sorts threads by where they are. After a `contentError` positions can't be trusted: every
 * unresolved thread is open, oldest first, and none is called detached (comments design,
 * "Outdated apps and content errors").
 */
export function arrangeThreads({
  threads,
  placements,
  contentError,
}: {
  threads: readonly Thread[];
  placements: ReadonlyMap<string, Placement>;
  contentError: boolean;
}): ArrangedThreads {
  const arranged: ArrangedThreads = { open: [], detached: [], waiting: [], resolved: [] };
  const starts = new Map<string, number>();
  const oldestFirst = [...threads].sort(
    (a, b) => compare(a.createdAt, b.createdAt) || compare(a.id, b.id),
  );
  for (const thread of oldestFirst) {
    if (thread.resolved !== null) {
      arranged.resolved.push(thread);
      continue;
    }
    if (contentError) {
      arranged.open.push(thread);
      continue;
    }
    const place = placements.get(thread.id);
    if (place?.status === 'placed') {
      starts.set(thread.id, place.from);
      arranged.open.push(thread);
    } else if (place?.status === 'detached') arranged.detached.push(thread);
    else arranged.waiting.push(thread);
  }
  if (!contentError) {
    // Stable, so threads that start together stay oldest first.
    arranged.open.sort((a, b) => (starts.get(a.id) ?? 0) - (starts.get(b.id) ?? 0));
  }
  arranged.resolved.sort((a, b) => compare(b.resolved?.at ?? '', a.resolved?.at ?? ''));
  return arranged;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
