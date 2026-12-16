import type { Timestamp } from '@coauthor/shared';

/**
 * How a list shows "Last edited", and "Last opened" the same way. The server's value is accurate to about 15 minutes, so
 * there are no relative times: today shows the time, this year the month and day, and
 * older the full date. "Today" and "this year" are in local time.
 */
export function formatLastEdited(at: Timestamp | null, now: Date, locale?: string): string {
  if (at === null) return 'Not edited yet';
  const date = new Date(at);
  const sameYear = date.getFullYear() === now.getFullYear();
  if (sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  }
  if (sameYear) {
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(date);
  }
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
}
