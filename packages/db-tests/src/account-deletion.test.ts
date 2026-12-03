import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { asUser, createUser, newId, seedDocument, seedGrant, sql } from './harness';
import { applyAs, currentCursor, mutation, pullAs } from './mutations';

const run = randomBytes(4).toString('hex');
let n = 0;
const uniqueEmail = (label: string) => `${label}-${run}-${n++}@example.com`;
// Asymmetric matchers are typed `any`; held as unknown so they nest in expected objects.
const aString: unknown = expect.any(String);
const aDate: unknown = expect.any(Date);

type InviteResult = { kind: 'grant'; grant_id: string } | { kind: 'invite'; invite_id: string };

async function createInvite(owner: string, docId: string, email: string, role: string) {
  const [r] = await asUser(
    owner,
    (tx) =>
      tx<{ r: InviteResult }[]>`select public.create_invite(${docId}, ${email}, ${role}) as r`,
  );
  return r!.r;
}

async function createLink(owner: string, docId: string, role: string) {
  const [r] = await asUser(
    owner,
    (tx) => tx<{ token: string }[]>`
      select public.create_share_link(${docId}, ${role}, ${null}) as token`,
  );
  return r!.token;
}

async function linkIdOf(docId: string): Promise<string> {
  const [l] = await sql<{ id: string }[]>`
    select id from public.share_links where resource_id = ${docId} order by created_at desc limit 1`;
  return l!.id;
}

/** Applies one mutation as `userId` and fails the test unless it was applied. */
async function applyOne(userId: string, op: string, payload: Record<string, unknown>) {
  const [r] = await applyAs(userId, [await mutation(op, payload)]);
  expect(r, `${op} as ${userId}`).toMatchObject({ status: 'applied' });
}

async function deleteAccountData(userId: string) {
  await sql`select public.delete_account_data(${userId})`;
}

async function profileOf(userId: string) {
  const [p] = await sql<
    {
      display_name: string;
      email: string | null;
      avatar_url: string | null;
      deleted_at: Date | null;
      change_seq: string | null;
    }[]
  >`select display_name, email, avatar_url, deleted_at, change_seq
    from public.profiles where id = ${userId}`;
  return p;
}

async function purgedAt(docId: string): Promise<Date | null> {
  const [d] = await sql<{ purged_at: Date | null }[]>`
    select purged_at from public.documents where id = ${docId}`;
  return d!.purged_at;
}

async function grantOf(docId: string, userId: string) {
  const [g] = await sql<{ id: string; role: string; revoked_at: Date | null }[]>`
    select id, role, revoked_at from public.access_grants
    where resource_id = ${docId} and principal_id = ${userId}`;
  return g;
}

async function liveGrantCount(userId: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`
    select count(*)::int as n from public.access_grants
    where principal_type = 'user' and principal_id = ${userId} and revoked_at is null`;
  return r!.n;
}

async function userStateCount(userId: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`
    select count(*)::int as n from public.document_user_state where user_id = ${userId}`;
  return r!.n;
}

/**
 * An owner with five documents (titles sort in this order: Link only, Only revoked,
 * Shared, Solo, Trashed) and one collaborator `b`:
 * - shared: b holds a live editor grant;
 * - solo: no other grant;
 * - trashed: b holds a viewer grant, then the owner trashed it;
 * - onlyRevoked: b's grant was revoked;
 * - linkOnly: a pending invite and an unused share link.
 */
async function ownerWithDocuments() {
  const [owner, b] = [await createUser(), await createUser()];
  const shared = (await seedDocument(owner, { title: 'Shared' })).docId;
  await seedGrant(shared, b, 'editor');
  const solo = (await seedDocument(owner, { title: 'Solo' })).docId;
  const trashed = (await seedDocument(owner, { title: 'Trashed' })).docId;
  await seedGrant(trashed, b, 'viewer');
  await applyOne(owner, 'document.trash', { id: trashed });
  const onlyRevoked = (await seedDocument(owner, { title: 'Only revoked' })).docId;
  await seedGrant(onlyRevoked, b, 'viewer');
  await applyOne(owner, 'grant.revoke', { resourceId: onlyRevoked, principalId: b });
  const linkOnly = (await seedDocument(owner, { title: 'Link only' })).docId;
  const inviteEmail = uniqueEmail('pending');
  const invite = await createInvite(owner, linkOnly, inviteEmail, 'viewer');
  if (invite.kind !== 'invite') throw new Error('expected an invite');
  await createLink(owner, linkOnly, 'viewer');
  const linkId = await linkIdOf(linkOnly);
  return {
    owner,
    b,
    shared,
    solo,
    trashed,
    onlyRevoked,
    linkOnly,
    inviteId: invite.invite_id,
    inviteEmail,
    linkId,
  };
}

describe('account deletion preview', () => {
  it('preview lists shared documents as blocking and the rest, trashed included, as to_purge, with their invites and links', async () => {
    const f = await ownerWithDocuments();
    const [p] = await sql<{ preview: unknown }[]>`
      select public._account_deletion_preview(${f.owner}) as preview`;
    expect(p!.preview).toEqual({
      blocking: [{ id: f.shared, title: 'Shared' }],
      to_purge: [
        { id: f.linkOnly, title: 'Link only', deleted_at: null },
        { id: f.onlyRevoked, title: 'Only revoked', deleted_at: null },
        { id: f.solo, title: 'Solo', deleted_at: null },
        { id: f.trashed, title: 'Trashed', deleted_at: aString },
      ],
      invites: [{ id: f.inviteId, resource_id: f.linkOnly, email: f.inviteEmail, role: 'viewer' }],
      share_links: [{ id: f.linkId, resource_id: f.linkOnly, role: 'viewer' }],
    });
    const [own] = await asUser(
      f.owner,
      (tx) => tx<{ preview: unknown }[]>`select public.account_deletion_preview() as preview`,
    );
    expect(own!.preview).toEqual(p!.preview);
  });
});

describe('delete_account_data', () => {
  it('delete_account_data refuses while a shared document is owned, and changes nothing', async () => {
    const f = await ownerWithDocuments();
    await expect(deleteAccountData(f.owner)).rejects.toThrow(/account_has_shared_documents/);
    expect((await profileOf(f.owner))!.deleted_at).toBeNull();
    for (const docId of [f.shared, f.solo, f.trashed, f.onlyRevoked, f.linkOnly]) {
      expect(await purgedAt(docId)).toBeNull();
    }
    expect((await grantOf(f.shared, f.b))!.revoked_at).toBeNull();
  });

  it('after transfer, or after revoking every collaborator, deletion goes through', async () => {
    const transferred = await ownerWithDocuments();
    await applyOne(transferred.owner, 'grant.transferOwnership', {
      resourceId: transferred.shared,
      toPrincipalId: transferred.b,
    });
    await deleteAccountData(transferred.owner);
    expect((await profileOf(transferred.owner))!.deleted_at).not.toBeNull();
    expect(await purgedAt(transferred.shared)).toBeNull(); // b owns it now

    const revoked = await ownerWithDocuments();
    await applyOne(revoked.owner, 'grant.revoke', {
      resourceId: revoked.shared,
      principalId: revoked.b,
    });
    await deleteAccountData(revoked.owner);
    expect((await profileOf(revoked.owner))!.deleted_at).not.toBeNull();
    expect(await purgedAt(revoked.shared)).not.toBeNull();
  });

  it('purges unshared documents, revokes the user’s other grants, deletes their personal state, and tombstones the profile', async () => {
    const f = await ownerWithDocuments();
    const others = (await seedDocument(f.b, { title: 'B’s document' })).docId;
    await seedGrant(others, f.owner, 'commenter');
    await applyOne(f.owner, 'grant.transferOwnership', {
      resourceId: f.shared,
      toPrincipalId: f.b,
    });
    const openedAt = new Date().toISOString();
    for (const documentId of [f.solo, f.shared, others]) {
      await applyOne(f.owner, 'userState.touch', { documentId, openedAt });
    }
    expect(await userStateCount(f.owner)).toBe(3);

    await deleteAccountData(f.owner);

    for (const docId of [f.solo, f.trashed, f.onlyRevoked, f.linkOnly]) {
      expect(await purgedAt(docId), docId).not.toBeNull();
    }
    const [invite] = await sql<{ revoked_at: Date | null }[]>`
      select revoked_at from public.invites where id = ${f.inviteId}`;
    expect(invite!.revoked_at).not.toBeNull();
    const [link] = await sql<{ revoked_at: Date | null }[]>`
      select revoked_at from public.share_links where id = ${f.linkId}`;
    expect(link!.revoked_at).not.toBeNull();
    expect((await grantOf(others, f.owner))!.revoked_at).not.toBeNull();
    expect((await grantOf(f.shared, f.owner))!.revoked_at).not.toBeNull();
    expect(await liveGrantCount(f.owner)).toBe(0);
    expect(await userStateCount(f.owner)).toBe(0);
    expect(await profileOf(f.owner)).toMatchObject({
      display_name: 'Deleted user',
      email: null,
      avatar_url: null,
      deleted_at: aDate,
    });
  });

  it('a collaborator’s next pull delivers the tombstone with the revoked grant', async () => {
    const [user, b] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(b);
    const grantId = await seedGrant(docId, user, 'editor');
    const cursorBefore = await currentCursor();

    await deleteAccountData(user);

    const page = await pullAs(b, cursorBefore);
    if ('reset_required' in page) throw new Error('unexpected reset');
    expect(page.grants).toContainEqual(
      expect.objectContaining({ id: grantId, revoked_at: aString }),
    );
    expect(page.profiles).toContainEqual(
      expect.objectContaining({
        id: user,
        display_name: 'Deleted user',
        email: null,
        deleted_at: aString,
      }),
    );
  });

  it('a second call is a no-op', async () => {
    const f = await ownerWithDocuments();
    await applyOne(f.owner, 'grant.revoke', { resourceId: f.shared, principalId: f.b });
    await deleteAccountData(f.owner);
    const profileBefore = await profileOf(f.owner);
    const cursorBefore = await currentCursor();

    await deleteAccountData(f.owner);

    expect(await profileOf(f.owner)).toEqual(profileBefore);
    expect(await currentCursor()).toBe(cursorBefore);
  });

  it('a brand-new user is deleted down to the tombstone', async () => {
    const user = await createUser();
    await deleteAccountData(user);
    expect(await profileOf(user)).toMatchObject({
      display_name: 'Deleted user',
      email: null,
      avatar_url: null,
      deleted_at: aDate,
    });
    expect(await liveGrantCount(user)).toBe(0);
    expect(await userStateCount(user)).toBe(0);
  });

  it('a missing profile is a no-op', async () => {
    await expect(deleteAccountData(await newId())).resolves.toBeUndefined();
  });

  it('a document shared concurrently makes the deletion fail', async () => {
    const [owner, b] = [await createUser(), await createUser()];
    const solo = (await seedDocument(owner, { title: 'Solo' })).docId;
    const token = await createLink(owner, solo, 'viewer');
    const redeemer = await sql.reserve();
    try {
      await redeemer`begin`;
      const [{ pid } = { pid: 0 }] = await redeemer<{ pid: number }[]>`
        select pg_backend_pid() as pid`;
      await redeemer`set local role authenticated`;
      await redeemer`select set_config('request.jwt.claims', ${JSON.stringify({ sub: b, role: 'authenticated' })}, true)`;
      await redeemer`select public.redeem_share_link(${token})`; // share-locks solo, uncommitted

      // Settled into a value so the rejection is never unhandled while we wait.
      const deletion = sql`select public.delete_account_data(${owner})`.then(
        () => null,
        (e: unknown) => e,
      );

      // The deletion must be blocked by the redeem before the redeem commits.
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const rows = await sql<{ n: number }[]>`
          select count(*)::int as n from pg_stat_activity
          where query like '%delete_account_data%'
            and wait_event_type = 'Lock'
            and ${pid}::int = any (pg_blocking_pids(pid))`;
        blocked = rows[0]!.n === 1;
        if (!blocked) await new Promise((r) => setTimeout(r, 50));
      }
      expect(blocked, 'delete_account_data waits on the redeem’s lock').toBe(true);

      await redeemer`commit`;
      const error = await deletion;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/account_has_shared_documents/);
    } finally {
      await redeemer`rollback`.catch(() => undefined);
      redeemer.release();
    }
    expect((await profileOf(owner))!.deleted_at).toBeNull();
    expect(await purgedAt(solo)).toBeNull();
    expect((await grantOf(solo, b))!.revoked_at).toBeNull();
  });

  it('a tombstone survives cleanup_tombstones', async () => {
    const user = await createUser();
    await deleteAccountData(user);
    await sql`update public.profiles set deleted_at = now() - interval '181 days' where id = ${user}`;
    await sql`select public.cleanup_tombstones()`;
    expect(await profileOf(user)).toMatchObject({ display_name: 'Deleted user' });
  });
});
