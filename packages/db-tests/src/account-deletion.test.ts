import type { CreateInviteResult } from '@coauthor/shared';
import { describe, expect, it } from 'vitest';
import {
  asUser,
  createUser,
  deleteAuthUser,
  newId,
  seedDocument,
  seedGrant,
  sql,
  uniqueEmail,
} from './harness';
import { applyIn, applyOne, applyAs, currentCursor, mutation, pullAs } from './mutations';
import { grantOf, linkIdOf, profileOf } from './reads';
import { createInvite, createLink, deleteAccountData } from './rpcs';
import { errorMessage, expectBlocked, settle, withSessions } from './sessions';

// Asymmetric matchers are typed `any`; held as unknown so they nest in expected objects.
const aString: unknown = expect.any(String);
const aDate: unknown = expect.any(Date);

async function purgedAt(docId: string): Promise<Date | null> {
  const [d] = await sql<{ purged_at: Date | null }[]>`
    select purged_at from public.documents where id = ${docId}`;
  return d!.purged_at;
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

/** A grant.set entry giving `principalId` an editor grant on `docId`. */
async function grantSetEntry(docId: string, principalId: string) {
  return mutation('grant.set', {
    id: await newId(),
    resourceId: docId,
    principalId,
    role: 'editor',
  });
}

/** A document.create entry for `docId`. */
async function documentCreateEntry(docId: string) {
  return mutation('document.create', {
    id: docId,
    title: 'Late',
    allowCopies: true,
    ownerGrantId: await newId(),
  });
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
      display_name: 'Unknown user',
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
        display_name: 'Unknown user',
        email: null,
        deleted_at: aString,
      }),
    );
  });

  it('the tombstone of a user who left earlier still reaches the document’s collaborators', async () => {
    // A former collaborator's comments stay in the document, so its collaborators need the
    // tombstone even though no live grant connects them to the user any more.
    const [user, b] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(b);
    const grantId = await seedGrant(docId, user, 'commenter');
    await sql`update public.access_grants set revoked_at = now() where id = ${grantId}`;
    const cursorBefore = await currentCursor();

    await deleteAccountData(user);

    const page = await pullAs(b, cursorBefore);
    if ('reset_required' in page) throw new Error('unexpected reset');
    expect(page.profiles).toContainEqual(
      expect.objectContaining({ id: user, display_name: 'Unknown user', email: null }),
    );
  });

  it('a live user’s profile changes do not reach collaborators they no longer share with', async () => {
    const [user, b] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(b);
    const grantId = await seedGrant(docId, user, 'commenter');
    await sql`update public.access_grants set revoked_at = now() where id = ${grantId}`;
    const cursorBefore = await currentCursor();

    await sql`update public.profiles set display_name = 'Renamed' where id = ${user}`;

    const page = await pullAs(b, cursorBefore);
    if ('reset_required' in page) throw new Error('unexpected reset');
    expect(page.profiles.map((p) => p.id)).not.toContain(user);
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
      display_name: 'Unknown user',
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
    await withSessions(2, async ([redeemer, deleter]) => {
      await redeemer!.beginAs(b);
      await redeemer!.sql`select public.redeem_share_link(${token})`; // share-locks solo, uncommitted

      const deletion = settle(deleter!.sql`select public.delete_account_data(${owner})`);
      await expectBlocked(deleter!, redeemer!);

      await redeemer!.commit();
      expect(errorMessage(await deletion)).toMatch(/account_has_shared_documents/);
    });
    expect((await profileOf(owner))!.deleted_at).toBeNull();
    expect(await purgedAt(solo)).toBeNull();
    expect((await grantOf(solo, b))!.revoked_at).toBeNull();
  });

  it('a share link redeemed while the owner’s deletion purges its document waits, then is refused purged', async () => {
    const [owner, b] = [await createUser(), await createUser()];
    const solo = (await seedDocument(owner, { title: 'Solo' })).docId;
    const token = await createLink(owner, solo, 'viewer');
    await withSessions(2, async ([deleter, redeemer]) => {
      await deleter!.begin();
      await deleter!.sql`select public.delete_account_data(${owner})`; // purges solo, uncommitted

      // The link still reads as live (its revocation is uncommitted), so redeem gets as far
      // as the document and waits on the purge's lock.
      await redeemer!.beginAs(b);
      const redemption = settle(redeemer!.sql`select public.redeem_share_link(${token})`);
      await expectBlocked(redeemer!, deleter!);

      await deleter!.commit();
      expect(errorMessage(await redemption)).toMatch(/purged/);
    });
    expect((await profileOf(owner))!.deleted_at).not.toBeNull();
    expect(await purgedAt(solo)).not.toBeNull();
    expect(await grantOf(solo, b)).toBeUndefined();
  });

  it('a document shared concurrently through an accepted invite makes the deletion fail', async () => {
    const owner = await createUser();
    const solo = (await seedDocument(owner, { title: 'Solo' })).docId;
    const email = uniqueEmail('accept');
    expect((await createInvite(owner, solo, email, 'viewer')).kind).toBe('invite');
    const b = await createUser({ email });
    await withSessions(2, async ([acceptor, deleter]) => {
      await acceptor!.beginAs(b);
      const [r] = await acceptor!.sql<{ n: number }[]>`select public.accept_pending_invites() as n`;
      expect(r!.n).toBe(1); // share-locks solo, uncommitted

      const deletion = settle(deleter!.sql`select public.delete_account_data(${owner})`);
      await expectBlocked(deleter!, acceptor!);

      await acceptor!.commit();
      expect(errorMessage(await deletion)).toMatch(/account_has_shared_documents/);
    });
    expect((await profileOf(owner))!.deleted_at).toBeNull();
    expect(await purgedAt(solo)).toBeNull();
    expect((await grantOf(solo, b))!.revoked_at).toBeNull();
  });

  it('another user’s grant.set to the user during the deletion waits, then is rejected', async () => {
    const [user, x] = [await createUser(), await createUser()];
    const xDoc = (await seedDocument(x, { title: 'X’s document' })).docId;
    const entry = await grantSetEntry(xDoc, user);
    await withSessions(2, async ([deleter, granter]) => {
      await deleter!.begin();
      await deleter!.sql`select public.delete_account_data(${user})`; // uncommitted

      await granter!.beginAs(x);
      const grant = applyIn(granter!, [entry]);
      const settled = settle(grant);
      await expectBlocked(granter!, deleter!);

      await deleter!.commit();
      expect(await settled).toBeNull();
      const [r] = await grant;
      expect(r).toMatchObject({ status: 'rejected', reason: 'invalid' });
      await granter!.commit();
    });
    expect(await grantOf(xDoc, user)).toBeUndefined();
    expect(await liveGrantCount(user)).toBe(0);
    const [p] = await sql<{ preview: { blocking: unknown[] } }[]>`
      select public._account_deletion_preview(${x}) as preview`;
    expect(p!.preview.blocking).toEqual([]);
  });

  it('another user’s create_invite for the user during the deletion waits, then makes no grant', async () => {
    const email = uniqueEmail('invitee');
    const [user, x] = [await createUser({ email }), await createUser()];
    const xDoc = (await seedDocument(x, { title: 'X’s document' })).docId;
    await withSessions(2, async ([deleter, inviter]) => {
      await deleter!.begin();
      await deleter!.sql`select public.delete_account_data(${user})`; // uncommitted

      await inviter!.beginAs(x);
      const invite = inviter!.sql<{ r: CreateInviteResult }[]>`
        select public.create_invite(${xDoc}, ${email}, 'editor') as r`;
      const settled = settle(invite);
      await expectBlocked(inviter!, deleter!);

      await deleter!.commit();
      expect(await settled).toBeNull();
      const [r] = await invite;
      expect(r!.r.kind).toBe('invite');
      await inviter!.commit();
    });
    expect(await grantOf(xDoc, user)).toBeUndefined();
    expect(await liveGrantCount(user)).toBe(0);
  });

  it('a grant.set to the user in flight when the deletion starts is revoked by it', async () => {
    const [user, x] = [await createUser(), await createUser()];
    const xDoc = (await seedDocument(x, { title: 'X’s document' })).docId;
    const entry = await grantSetEntry(xDoc, user);
    await withSessions(2, async ([granter, deleter]) => {
      await granter!.beginAs(x);
      const [r] = await applyIn(granter!, [entry]);
      expect(r).toMatchObject({ status: 'applied' }); // uncommitted

      const deletion = settle(deleter!.sql`select public.delete_account_data(${user})`);
      await expectBlocked(deleter!, granter!);

      await granter!.commit();
      expect(await deletion).toBeNull();
    });
    expect((await profileOf(user))!.deleted_at).not.toBeNull();
    expect((await grantOf(xDoc, user))!.revoked_at).not.toBeNull();
    expect(await liveGrantCount(user)).toBe(0);
  });

  it('a document the user is creating when the deletion starts is purged with the rest', async () => {
    const user = await createUser();
    const docId = await newId();
    const entry = await documentCreateEntry(docId);
    await withSessions(2, async ([creator, deleter]) => {
      await creator!.beginAs(user);
      const [r] = await applyIn(creator!, [entry]);
      expect(r).toMatchObject({ status: 'applied' }); // uncommitted

      const deletion = settle(deleter!.sql`select public.delete_account_data(${user})`);
      await expectBlocked(deleter!, creator!);

      await creator!.commit();
      expect(await deletion).toBeNull();
    });
    expect((await profileOf(user))!.deleted_at).not.toBeNull();
    expect(await purgedAt(docId)).not.toBeNull();
    expect(await liveGrantCount(user)).toBe(0);
  });

  it('a write the user sends while the deletion is running waits, then is refused', async () => {
    const user = await createUser();
    const docId = await newId();
    const entry = await documentCreateEntry(docId);
    await withSessions(2, async ([deleter, creator]) => {
      await deleter!.begin();
      await deleter!.sql`select public.delete_account_data(${user})`; // uncommitted

      await creator!.beginAs(user);
      const write = settle(applyIn(creator!, [entry]));
      await expectBlocked(creator!, deleter!);

      await deleter!.commit();
      expect(errorMessage(await write)).toMatch(/forbidden/);
    });
    expect((await profileOf(user))!.deleted_at).not.toBeNull();
    const docs = await sql`select id from public.documents where id = ${docId}`;
    expect(docs).toHaveLength(0);
  });

  it('stable RPCs work in a read-only transaction, and still refuse a tombstoned caller', async () => {
    const user = await createUser();
    const readOnly = { readOnly: true };
    const r = await asUser(
      user,
      async (tx) => {
        const [pull] = await tx<{ page: { has_more: boolean } }[]>`
          select public.pull_changes(0) as page`;
        const search = await tx`select public.search_profiles('zz')`;
        const [preview] = await tx<{ preview: Record<string, unknown> }[]>`
          select public.account_deletion_preview() as preview`;
        return { pull: pull!.page, search, preview: preview!.preview };
      },
      readOnly,
    );
    expect(r.pull.has_more).toBe(false);
    expect(r.search).toHaveLength(0);
    expect(r.preview).toEqual({ blocking: [], to_purge: [], invites: [], share_links: [] });

    await deleteAccountData(user);
    await expect(asUser(user, (tx) => tx`select public.pull_changes(0)`, readOnly)).rejects.toThrow(
      /forbidden/,
    );
    await expect(
      asUser(user, (tx) => tx`select public.search_profiles('zz')`, readOnly),
    ).rejects.toThrow(/forbidden/);
    await expect(
      asUser(user, (tx) => tx`select public.account_deletion_preview()`, readOnly),
    ).rejects.toThrow(/forbidden/);
  });

  it('a tombstone survives cleanup_tombstones', async () => {
    const user = await createUser();
    const { docId } = await seedDocument(user);
    await deleteAccountData(user); // purges the unshared document, revoking its grant
    const [r] = await sql<{ grants: number; documents: number }[]>`
      select grants, documents from public.cleanup_tombstones(
        now() + interval '181 days', interval '180 days', ${[docId]}::uuid[], ${[user]}::uuid[])`;
    expect(r).toEqual({ grants: 1, documents: 1 });
    expect(await profileOf(user)).toMatchObject({ display_name: 'Unknown user' });
  });
});

async function authRowCount(userId: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`
    select count(*)::int as n from auth.users where id = ${userId}`;
  return r!.n;
}

describe('deleting the Auth user', () => {
  it('runs the cleanup in the same transaction: the auth row is gone, the profile is a tombstone, unshared documents are purged', async () => {
    const user = await createUser();
    const { docId } = await seedDocument(user);
    await deleteAuthUser(user);
    expect(await authRowCount(user)).toBe(0);
    expect(await profileOf(user)).toMatchObject({
      display_name: 'Unknown user',
      email: null,
      avatar_url: null,
    });
    expect((await profileOf(user))!.deleted_at).not.toBeNull();
    expect(await purgedAt(docId)).not.toBeNull();
    expect(await liveGrantCount(user)).toBe(0);
  });

  it('fails as a whole while a shared document is owned: the auth row and the profile are untouched', async () => {
    const user = await createUser();
    const other = await createUser();
    const { docId } = await seedDocument(user);
    await seedGrant(docId, other, 'editor');
    const before = await profileOf(user);
    await expect(deleteAuthUser(user)).rejects.toThrow(/account_has_shared_documents/);
    expect(await authRowCount(user)).toBe(1);
    expect(await profileOf(user)).toEqual(before);
    expect(before!.deleted_at).toBeNull();
    expect(await purgedAt(docId)).toBeNull();
  });

  it('no API or Auth role may call the trigger function directly', async () => {
    const rows = await sql<{ role: string; ok: boolean }[]>`
      select r.role, has_function_privilege(r.role, 'public._on_auth_user_delete()', 'execute') as ok
      from unnest(array['anon', 'authenticated', 'service_role', 'supabase_auth_admin']) as r(role)`;
    expect(rows.filter((r) => r.ok).map((r) => r.role)).toEqual([]);
  });

  it('a token issued before the deletion can do nothing', async () => {
    const user = await createUser();
    await deleteAuthUser(user);
    await expect(pullAs(user, 0)).rejects.toThrow(/forbidden/);
    const m = await mutation('document.create', {
      id: await newId(),
      title: 'Late',
      allowCopies: true,
      ownerGrantId: await newId(),
    });
    await expect(applyAs(user, [m])).rejects.toThrow(/forbidden/);
  });

  it('signing up again with the same email gives a fresh live profile, and a pending invite still converts', async () => {
    const owner = await createUser();
    const email = uniqueEmail('again');
    const old = await createUser({ email });
    const { docId } = await seedDocument(owner);
    await deleteAuthUser(old);
    const tombstone = await profileOf(old);
    // The address now has no live profile, so the invite stays pending.
    expect((await createInvite(owner, docId, email, 'commenter')).kind).toBe('invite');

    const fresh = await createUser({ email });
    expect(fresh).not.toBe(old);
    expect(await profileOf(fresh)).toMatchObject({ email, deleted_at: null });
    const [r] = await asUser(
      fresh,
      (tx) => tx<{ n: number }[]>`select public.accept_pending_invites() as n`,
    );
    expect(r!.n).toBe(1);
    expect(await grantOf(docId, fresh)).toMatchObject({ role: 'commenter', revoked_at: null });
    expect(await profileOf(old)).toEqual(tombstone);
  });
});
