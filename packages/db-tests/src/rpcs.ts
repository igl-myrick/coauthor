// One-line wrappers for the online-only RPCs (spec §8) and the server-only account
// cleanup, each called as the role that calls it in the app. Roles are plain strings so a
// test can pass an invalid one.
import { asUser, sql } from './harness';

export type InviteResult =
  { kind: 'grant'; grant_id: string } | { kind: 'invite'; invite_id: string };

export async function createInvite(
  ownerId: string,
  docId: string,
  email: string,
  role: string,
): Promise<InviteResult> {
  const [r] = await asUser(
    ownerId,
    (tx) =>
      tx<{ r: InviteResult }[]>`select public.create_invite(${docId}, ${email}, ${role}) as r`,
  );
  return r!.r;
}

/** Accepts the user's pending invites. Returns how many were accepted. */
export async function acceptInvites(userId: string): Promise<number> {
  const [r] = await asUser(
    userId,
    (tx) => tx<{ n: number }[]>`select public.accept_pending_invites() as n`,
  );
  return r!.n;
}

/** Creates a share link. Returns its raw token. */
export async function createLink(
  ownerId: string,
  docId: string,
  role: string,
  expiresAt?: Date,
): Promise<string> {
  const [r] = await asUser(
    ownerId,
    (tx) => tx<{ token: string }[]>`
      select public.create_share_link(${docId}, ${role}, ${expiresAt ?? null}) as token`,
  );
  return r!.token;
}

/** Redeems a share link token. Returns the document ID. */
export async function redeem(userId: string, token: string): Promise<string> {
  const [r] = await asUser(
    userId,
    (tx) => tx<{ id: string }[]>`select public.redeem_share_link(${token}) as id`,
  );
  return r!.id;
}

/** Runs the account cleanup as the server does, without deleting the Auth user. */
export async function deleteAccountData(userId: string): Promise<void> {
  await sql`select public.delete_account_data(${userId})`;
}
