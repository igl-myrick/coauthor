import type { Timestamp } from '@coauthor/shared';

/** `Jan 14`, with the year when it isn't `now`'s. */
export function shortDate(at: Timestamp, now: Date): string {
  const date = new Date(at);
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date);
}
