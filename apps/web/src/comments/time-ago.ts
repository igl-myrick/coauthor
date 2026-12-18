import { shortDate } from '../sharing/short-date';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago, as a comment shows it: `now`, `5m`, `2h`, `3d`, then the date. */
export function timeAgo(at: string, now: Date): string {
  const ago = now.getTime() - Date.parse(at);
  if (ago < MINUTE) return 'now';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)}m`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)}h`;
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)}d`;
  return shortDate(at, now);
}
