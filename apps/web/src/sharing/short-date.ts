import type { Timestamp } from '@coauthor/shared';

/** `Jan 14`, with the year when it isn't `now`'s. */
export function shortDate(at: Timestamp, now: Date): string {
  const date = new Date(at);
  return new Intl.DateTimeFormat(undefined, dayOf(date, now)).format(date);
}

/** `Jan 14, 3:05 PM`, with the year when it isn't `now`'s. */
export function shortDateTime(at: Timestamp, now: Date, locale?: string): string {
  const date = new Date(at);
  return new Intl.DateTimeFormat(locale, {
    ...dayOf(date, now),
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function dayOf(date: Date, now: Date): Intl.DateTimeFormatOptions {
  return {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  };
}
