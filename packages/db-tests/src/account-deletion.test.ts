import { randomBytes } from 'node:crypto';
import type postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { asUser, createUser, deleteAuthUser, newId, seedDocument, seedGrant, sql } from './harness';
import type { MutationOp, MutationPayloads } from '@coauthor/shared';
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
async function applyOne<Op extends MutationOp>(
  userId: string,
  op: Op,
  payload: MutationPayloads[Op],
) {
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

async function pidOf(conn: postgres.ReservedSql): Promise<number> {
  const [r] = await conn<{ pid: number }[]>`select pg_backend_pid() as pid`;
  return r!.pid;
}

/** Begins a transaction on `conn` as the signed-in user `userId`. Returns its pid. */
async function beginAs(conn: postgres.ReservedSql, userId: string): Promise<number> {
  await conn`begin`;
  await conn`set local role authenticated`;
  await conn`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: 'authenticated' })}, true)`;
  return pidOf(conn);
}

/** Settles a query into null or its error, so a rejection is never unhandled while we wait. */
function settle(query: PromiseLike<unknown>): Promise<unknown> {
  return Promise.resolve(query).then(
    () => null,
    (e: unknown) => e,
  );
}

function errorMessage(e: unknown): string {
  expect(e).toBeInstanceOf(Error);
  return (e as Error).message;
}

/** Fails unless backend `waiter` is soon waiting on a lock held by backend `blocker`. */
async function expectBlocked(waiter: number, blocker: number) {
  let blocked = false;
  for (let i = 0; i < 100 && !blocked; i++) {
    const [r] = await sql<{ blocked: boolean }[]>`
      select ${blocker}::int = any (pg_blocking_pids(${waiter}::int)) as blocked`;
    blocked = r!.blocked;
    if (!blocked) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(blocked, `backend ${waiter} waits on a lock held by ${blocker}`).toBe(true);
}

/** A one-mutation batch, as the JSON text apply_mutations takes. */
async function batchOf<Op extends MutationOp>(
  op: Op,
  payload: MutationPayloads[Op],
): Promise<string> {
  return JSON.stringify([await mutation(op, payload)]);
}

/** A one-mutation document.create batch. */
async function documentCreate(docId: string): Promise<string> {
  return batchOf('document.create', {
    id: docId,
    title: 'Late',
    allowCopies: true,
    ownerGrantId: await newId(),
  });
}

/** A one-mutation grant.set batch giving `principalId` an editor grant on `docId`. */
async function grantSet(docId: string, principalId: string): Promise<string> {
  return batchOf('grant.set', {
    id: await newId(),
    resourceId: docId,
    principalId,
    role: 'editor',
  });
}

type ApplyResults = { results: { status: string; reason?: string }[] }[];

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
    const redeemer = await sql.reserve();
    const deleter = await sql.reserve();
    try {
      const redeemerPid = await beginAs(redeemer, b);
      await redeemer`select public.redeem_share_link(${token})`; // share-locks solo, uncommitted

      const deleterPid = await pidOf(deleter);
      const deletion = settle(deleter`select public.delete_account_data(${owner})`);
      await expectBlocked(deleterPid, redeemerPid);

      await redeemer`commit`;
      expect(errorMessage(await deletion)).toMatch(/account_has_shared_documents/);
    } finally {
      await redeemer`rollback`.catch(() => undefined);
      redeemer.release();
      deleter.release();
    }
    expect((await profileOf(owner))!.deleted_at).toBeNull();
    expect(await purgedAt(solo)).toBeNull();
    expect((await grantOf(solo, b))!.revoked_at).toBeNull();
  });

  it('a document shared concurrently through an accepted invite makes the deletion fail', async () => {
    const owner = await createUser();
    const solo = (await seedDocument(owner, { title: 'Solo' })).docId;
    const email = uniqueEmail('accept');
    expect((await createInvite(owner, solo, email, 'viewer')).kind).toBe('invite');
    const b = await createUser({ email });
    const acceptor = await sql.reserve();
    const deleter = await sql.reserve();
    try {
      const acceptorPid = await beginAs(acceptor, b);
      const [r] = await acceptor<{ n: number }[]>`select public.accept_pending_invites() as n`;
      expect(r!.n).toBe(1); // share-locks solo, uncommitted

      const deleterPid = await pidOf(deleter);
      const deletion = settle(deleter`select public.delete_account_data(${owner})`);
      await expectBlocked(deleterPid, acceptorPid);

      await acceptor`commit`;
      expect(errorMessage(await deletion)).toMatch(/account_has_shared_documents/);
    } finally {
      await acceptor`rollback`.catch(() => undefined);
      acceptor.release();
      deleter.release();
    }
    expect((await profileOf(owner))!.deleted_at).toBeNull();
    expect(await purgedAt(solo)).toBeNull();
    expect((await grantOf(solo, b))!.revoked_at).toBeNull();
  });

  it('another user’s grant.set to the user during the deletion waits, then is rejected', async () => {
    const [user, x] = [await createUser(), await createUser()];
    const xDoc = (await seedDocument(x, { title: 'X’s document' })).docId;
    const batch = await grantSet(xDoc, user);
    const deleter = await sql.reserve();
    const granter = await sql.reserve();
    try {
      await deleter`begin`;
      const deleterPid = await pidOf(deleter);
      await deleter`select public.delete_account_data(${user})`; // uncommitted

      const granterPid = await beginAs(granter, x);
      const grant = granter<ApplyResults>`
        select public.apply_mutations(${batch}::text::jsonb) as results`;
      const settled = settle(grant);
      await expectBlocked(granterPid, deleterPid);

      await deleter`commit`;
      expect(await settled).toBeNull();
      const [r] = await grant;
      expect(r!.results[0]).toMatchObject({ status: 'rejected', reason: 'invalid' });
      await granter`commit`;
    } finally {
      await deleter`rollback`.catch(() => undefined);
      await granter`rollback`.catch(() => undefined);
      deleter.release();
      granter.release();
    }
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
    const deleter = await sql.reserve();
    const inviter = await sql.reserve();
    try {
      await deleter`begin`;
      const deleterPid = await pidOf(deleter);
      await deleter`select public.delete_account_data(${user})`; // uncommitted

      const inviterPid = await beginAs(inviter, x);
      const invite = inviter<{ r: InviteResult }[]>`
        select public.create_invite(${xDoc}, ${email}, 'editor') as r`;
      const settled = settle(invite);
      await expectBlocked(inviterPid, deleterPid);

      await deleter`commit`;
      expect(await settled).toBeNull();
      const [r] = await invite;
      expect(r!.r.kind).toBe('invite');
      await inviter`commit`;
    } finally {
      await deleter`rollback`.catch(() => undefined);
      await inviter`rollback`.catch(() => undefined);
      deleter.release();
      inviter.release();
    }
    expect(await grantOf(xDoc, user)).toBeUndefined();
    expect(await liveGrantCount(user)).toBe(0);
  });

  it('a grant.set to the user in flight when the deletion starts is revoked by it', async () => {
    const [user, x] = [await createUser(), await createUser()];
    const xDoc = (await seedDocument(x, { title: 'X’s document' })).docId;
    const batch = await grantSet(xDoc, user);
    const granter = await sql.reserve();
    const deleter = await sql.reserve();
    try {
      const granterPid = await beginAs(granter, x);
      const [r] = await granter<ApplyResults>`
        select public.apply_mutations(${batch}::text::jsonb) as results`;
      expect(r!.results[0]).toMatchObject({ status: 'applied' }); // uncommitted

      const deleterPid = await pidOf(deleter);
      const deletion = settle(deleter`select public.delete_account_data(${user})`);
      await expectBlocked(deleterPid, granterPid);

      await granter`commit`;
      expect(await deletion).toBeNull();
    } finally {
      await granter`rollback`.catch(() => undefined);
      granter.release();
      deleter.release();
    }
    expect((await profileOf(user))!.deleted_at).not.toBeNull();
    expect((await grantOf(xDoc, user))!.revoked_at).not.toBeNull();
    expect(await liveGrantCount(user)).toBe(0);
  });

  it('a document the user is creating when the deletion starts is purged with the rest', async () => {
    const user = await createUser();
    const docId = await newId();
    const create = await documentCreate(docId);
    const creator = await sql.reserve();
    const deleter = await sql.reserve();
    try {
      const creatorPid = await beginAs(creator, user);
      const [r] = await creator<{ results: { status: string }[] }[]>`
        select public.apply_mutations(${create}::text::jsonb) as results`;
      expect(r!.results[0]).toMatchObject({ status: 'applied' }); // uncommitted

      const deleterPid = await pidOf(deleter);
      const deletion = settle(deleter`select public.delete_account_data(${user})`);
      await expectBlocked(deleterPid, creatorPid);

      await creator`commit`;
      expect(await deletion).toBeNull();
    } finally {
      await creator`rollback`.catch(() => undefined);
      creator.release();
      deleter.release();
    }
    expect((await profileOf(user))!.deleted_at).not.toBeNull();
    expect(await purgedAt(docId)).not.toBeNull();
    expect(await liveGrantCount(user)).toBe(0);
  });

  it('a write the user sends while the deletion is running waits, then is refused', async () => {
    const user = await createUser();
    const docId = await newId();
    const create = await documentCreate(docId);
    const deleter = await sql.reserve();
    const creator = await sql.reserve();
    try {
      await deleter`begin`;
      const deleterPid = await pidOf(deleter);
      await deleter`select public.delete_account_data(${user})`; // uncommitted

      const creatorPid = await beginAs(creator, user);
      const write = settle(creator`select public.apply_mutations(${create}::text::jsonb)`);
      await expectBlocked(creatorPid, deleterPid);

      await deleter`commit`;
      expect(errorMessage(await write)).toMatch(/forbidden/);
    } finally {
      await deleter`rollback`.catch(() => undefined);
      await creator`rollback`.catch(() => undefined);
      deleter.release();
      creator.release();
    }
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
