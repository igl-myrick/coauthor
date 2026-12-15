import type { Timestamp } from '@coauthor/shared';

/**
 * The message the owner copies and sends to someone they invited, since coauthor sends no
 * email. It names the address to sign in with: an account with another one gets nothing.
 */
export function inviteMessage({
  title,
  email,
  expiresAt,
  origin,
  locale,
}: {
  title: string;
  email: string;
  expiresAt: Timestamp;
  /** The web app's address. */
  origin: string;
  locale?: string;
}): string {
  const what = title.trim() === '' ? 'a document' : `"${title}"`;
  const expiry = new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(new Date(expiresAt));
  return (
    `I've shared ${what} with you on coauthor. Sign in at ${origin} with a Google or GitHub ` +
    `account that uses ${email}, and you'll find it in your documents. ` +
    `This invite expires on ${expiry}.`
  );
}
