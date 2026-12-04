import { describe, expect, it } from 'vitest';
import {
  asUser,
  createUser,
  newId,
  seedDocument,
  runId,
  seedGrant,
  sql,
  uniqueEmail,
} from './harness';
import { applyAs, mutation, pullAs } from './mutations';
import { grantOf, linkIdOf } from './reads';
import { acceptInvites, createInvite, createLink, redeem } from './rpcs';
import { errorMessage, expectBlocked, settle, withSessions } from './sessions';

describe('invites', () => {
  it('create_invite grants directly when one confirmed profile matches the email', async () => {
    const owner = await createUser();
    const email = uniqueEmail('friend');
    const friend = await createUser({ email });
    const { docId } = await seedDocument(owner);
    const r = await createInvite(owner, docId, email.toUpperCase(), 'editor');
    expect(r.kind).toBe('grant');
    expect(await grantOf(docId, friend)).toMatchObject({ role: 'editor', revoked_at: null });
  });

  it('create_invite stores an invite when no profile matches, and accept_pending_invites converts it at sign-in', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const email = uniqueEmail('later');
    const r = await createInvite(owner, docId, email, 'commenter');
    expect(r.kind).toBe('invite');
    const newUser = await createUser({ email });
    expect(await acceptInvites(newUser)).toBe(1);
    expect(await acceptInvites(newUser)).toBe(0); // already accepted
    expect(await grantOf(docId, newUser)).toMatchObject({ role: 'commenter' });
    const p = await pullAs(newUser, 0);
    if ('reset_required' in p) throw new Error('unexpected reset');
    expect(p.documents.map((d) => d.id)).toEqual([docId]);
  });

  it('accept_pending_invites ignores invites for an unconfirmed email and expired invites', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const unconfirmedEmail = uniqueEmail('unconfirmed');
    const expiredEmail = uniqueEmail('expired');
    await createInvite(owner, docId, unconfirmedEmail, 'viewer');
    const expired = await createInvite(owner, docId, expiredEmail, 'viewer');
    if (expired.kind !== 'invite') throw new Error('expected an invite');
    await sql`update public.invites set expires_at = now() - interval '1 day' where id = ${expired.invite_id}`;
    const unconfirmed = await createUser({ email: unconfirmedEmail, confirmed: false });
    const late = await createUser({ email: expiredEmail });
    expect(await acceptInvites(unconfirmed)).toBe(0);
    expect(await acceptInvites(late)).toBe(0);
    expect(await grantOf(docId, unconfirmed)).toBeUndefined();
    expect(await grantOf(docId, late)).toBeUndefined();
  });

  it('create_invite rejects the owner role, non-owners, and ambiguous emails', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    await expect(createInvite(owner, docId, uniqueEmail('x'), 'owner')).rejects.toThrow(
      /owner_rule/,
    );
    await expect(createInvite(owner, docId, uniqueEmail('x'), 'boss')).rejects.toThrow(/invalid/);
    await expect(createInvite(editor, docId, uniqueEmail('x'), 'viewer')).rejects.toThrow(
      /forbidden/,
    );
    const dup = uniqueEmail('dup');
    await createUser({ email: dup });
    await createUser({ email: dup, ssoUser: true });
    await expect(createInvite(owner, docId, dup, 'viewer')).rejects.toThrow(/ambiguous_email/);
  });

  it("create_invite for the owner's own email is rejected owner_rule; for an existing collaborator it changes their role", async () => {
    const ownerEmail = uniqueEmail('owner');
    const owner = await createUser({ email: ownerEmail });
    const viewerEmail = uniqueEmail('viewer');
    const viewer = await createUser({ email: viewerEmail });
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, viewer, 'viewer');
    await expect(createInvite(owner, docId, ownerEmail, 'editor')).rejects.toThrow(/owner_rule/);
    await createInvite(owner, docId, viewerEmail, 'editor');
    expect(await grantOf(docId, viewer)).toMatchObject({ role: 'editor' });
  });

  it('revoke_invite and list_invites are owner-only', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const invite = await createInvite(owner, docId, uniqueEmail('pending'), 'viewer');
    if (invite.kind !== 'invite') throw new Error('expected an invite');
    const list = await asUser(
      owner,
      (tx) => tx<{ i: { id: string } }[]>`select public.list_invites(${docId}) as i`,
    );
    expect(list.map((r) => r.i.id)).toEqual([invite.invite_id]);
    await expect(asUser(editor, (tx) => tx`select public.list_invites(${docId})`)).rejects.toThrow(
      /forbidden/,
    );
    await expect(
      asUser(editor, (tx) => tx`select public.revoke_invite(${invite.invite_id})`),
    ).rejects.toThrow(/forbidden/);
    await asUser(owner, (tx) => tx`select public.revoke_invite(${invite.invite_id})`);
    const after = await asUser(owner, (tx) => tx`select public.list_invites(${docId}) as i`);
    expect(after).toHaveLength(0);
  });
});

describe('share links', () => {
  it('share link: create returns a token once; list never exposes token_hash', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const token = await createLink(owner, docId, 'viewer');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const list = await asUser(
      owner,
      (tx) => tx<{ l: Record<string, unknown> }[]>`select public.list_share_links(${docId}) as l`,
    );
    expect(list).toHaveLength(1);
    expect(list[0]!.l).toMatchObject({ resource_id: docId, role: 'viewer' });
    expect(list[0]!.l).not.toHaveProperty('token_hash');
  });

  it('authenticated can select share_links columns but not token_hash', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await createLink(owner, docId, 'viewer');
    const rows = await asUser(
      owner,
      (tx) => tx`select id, role from public.share_links where resource_id = ${docId}`,
    );
    expect(rows).toHaveLength(1);
    await expect(
      asUser(owner, (tx) => tx`select token_hash from public.share_links`),
    ).rejects.toThrow(/permission denied/);
  });

  it('redeem_share_link creates a link-sourced grant, never changes a direct grant', async () => {
    const [owner, fresh, viewer, editor] = [
      await createUser(),
      await createUser(),
      await createUser(),
      await createUser(),
    ];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, viewer, 'viewer');
    await seedGrant(docId, editor, 'editor');
    const token = await createLink(owner, docId, 'commenter');
    const linkId = await linkIdOf(docId);
    expect(await redeem(fresh, token)).toBe(docId);
    expect(await grantOf(docId, fresh)).toMatchObject({
      role: 'commenter',
      source_link_id: linkId,
    });
    expect(await redeem(viewer, token)).toBe(docId);
    expect(await grantOf(docId, viewer)).toMatchObject({ role: 'viewer', source_link_id: null });
    await redeem(editor, token);
    expect(await grantOf(docId, editor)).toMatchObject({ role: 'editor', source_link_id: null });
    expect(await redeem(owner, token)).toBe(docId);
    expect(await grantOf(docId, owner)).toMatchObject({ role: 'owner' });
  });

  it('redeem_share_link raises a lower link-sourced grant, and revoking the link spares direct grants', async () => {
    const [owner, linked, direct] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, direct, 'viewer');
    await redeem(linked, await createLink(owner, docId, 'viewer'));
    const editorToken = await createLink(owner, docId, 'editor');
    const editorLink = await linkIdOf(docId);
    await redeem(linked, editorToken);
    await redeem(direct, editorToken);
    expect(await grantOf(docId, linked)).toMatchObject({
      role: 'editor',
      source_link_id: editorLink,
    });
    await asUser(owner, (tx) => tx`select public.revoke_share_link(${editorLink})`);
    expect((await grantOf(docId, linked))!.revoked_at).not.toBeNull();
    expect(await grantOf(docId, direct)).toMatchObject({
      role: 'viewer',
      revoked_at: null,
      source_link_id: null,
    });
  });

  it('redeem_share_link revives a grant the user left', async () => {
    const [owner, user] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const token = await createLink(owner, docId, 'viewer');
    await redeem(user, token);
    await applyAs(user, [await mutation('grant.leave', { resourceId: docId })]);
    await redeem(user, token);
    expect(await grantOf(docId, user)).toMatchObject({ role: 'viewer', revoked_at: null });
  });

  it('redeem_share_link rejects revoked, expired, trashed-document and purged-document links', async () => {
    const [owner, user] = [await createUser(), await createUser()];
    const revokedDoc = await seedDocument(owner);
    const revoked = await createLink(owner, revokedDoc.docId, 'viewer');
    await asUser(
      owner,
      async (tx) => tx`select public.revoke_share_link(${await linkIdOf(revokedDoc.docId)})`,
    );
    await expect(redeem(user, revoked)).rejects.toThrow(/not_found/);

    const expiredDoc = await seedDocument(owner);
    const expired = await createLink(owner, expiredDoc.docId, 'viewer');
    await sql`update public.share_links set expires_at = now() - interval '1 minute' where resource_id = ${expiredDoc.docId}`;
    await expect(redeem(user, expired)).rejects.toThrow(/not_found/);

    const trashedDoc = await seedDocument(owner);
    const trashed = await createLink(owner, trashedDoc.docId, 'viewer');
    await applyAs(owner, [await mutation('document.trash', { id: trashedDoc.docId })]);
    await expect(redeem(user, trashed)).rejects.toThrow(/trashed/);

    // Purge revokes the document's links, so its link is just not found.
    const purgedDoc = await seedDocument(owner);
    const purged = await createLink(owner, purgedDoc.docId, 'viewer');
    await sql`select public.purge_document(${purgedDoc.docId})`;
    await expect(redeem(user, purged)).rejects.toThrow(/not_found/);

    await expect(redeem(user, 'no-such-token')).rejects.toThrow(/not_found/);
    for (const doc of [revokedDoc, expiredDoc, trashedDoc, purgedDoc]) {
      expect(await grantOf(doc.docId, user)).toBeUndefined();
    }
  });

  it('a revoked or expired link on a trashed document is not_found, never trashed', async () => {
    const [owner, user] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const revoked = await createLink(owner, docId, 'viewer');
    const revokedId = await linkIdOf(docId);
    await asUser(owner, (tx) => tx`select public.revoke_share_link(${revokedId})`);
    const expired = await createLink(owner, docId, 'editor');
    await sql`update public.share_links set expires_at = now() - interval '1 minute'
      where id = ${await linkIdOf(docId)}`;
    await applyAs(owner, [await mutation('document.trash', { id: docId })]);

    await expect(redeem(user, revoked)).rejects.toThrow(/not_found/);
    await expect(redeem(user, expired)).rejects.toThrow(/not_found/);
    expect(await grantOf(docId, user)).toBeUndefined();
  });

  it('redeem_share_link by the owner leaves their grant as it is', async () => {
    const owner = await createUser();
    const { docId, ownerGrantId } = await seedDocument(owner);
    const token = await createLink(owner, docId, 'viewer');
    expect(await redeem(owner, token)).toBe(docId);
    expect(await grantOf(docId, owner)).toMatchObject({
      id: ownerGrantId,
      role: 'owner',
      source_link_id: null,
    });
  });

  it('revoke_share_link revokes link-sourced grants but not ones the owner has since changed', async () => {
    const [owner, a, b] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const token = await createLink(owner, docId, 'viewer');
    await redeem(a, token);
    await redeem(b, token);
    await applyAs(owner, [
      await mutation('grant.set', {
        id: await newId(),
        resourceId: docId,
        principalId: b,
        role: 'commenter',
      }),
    ]);
    const linkId = await linkIdOf(docId);
    await expect(asUser(a, (tx) => tx`select public.revoke_share_link(${linkId})`)).rejects.toThrow(
      /forbidden/,
    );
    await asUser(owner, (tx) => tx`select public.revoke_share_link(${linkId})`);
    expect((await grantOf(docId, a))!.revoked_at).not.toBeNull();
    expect(await grantOf(docId, b)).toMatchObject({ role: 'commenter', revoked_at: null });
  });

  it("purge revokes the document's share links and invites", async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await createLink(owner, docId, 'viewer');
    await createInvite(owner, docId, uniqueEmail('purge'), 'viewer');
    await sql`select public.purge_document(${docId})`;
    const [r] = await sql<{ links: number; invites: number }[]>`
      select (select count(*)::int from public.share_links
               where resource_id = ${docId} and revoked_at is null) as links,
             (select count(*)::int from public.invites
               where resource_id = ${docId} and revoked_at is null) as invites`;
    expect(r).toEqual({ links: 0, invites: 0 });
  });

  it('create_share_link is owner-only and never grants the owner role', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    await expect(createLink(editor, docId, 'viewer')).rejects.toThrow(/forbidden/);
    await expect(createLink(owner, docId, 'owner')).rejects.toThrow(/owner_rule/);
  });
});

describe('share links under concurrency', () => {
  it('a redeem while the link is being revoked waits, then is not_found and grants nothing', async () => {
    const [owner, user] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const token = await createLink(owner, docId, 'viewer');
    const linkId = await linkIdOf(docId);
    await withSessions(2, async ([revoker, redeemer]) => {
      await revoker!.beginAs(owner);
      await revoker!.sql`select public.revoke_share_link(${linkId})`; // uncommitted

      await redeemer!.beginAs(user);
      const redemption = settle(redeemer!.sql`select public.redeem_share_link(${token})`);
      await expectBlocked(redeemer!, revoker!);

      await revoker!.commit();
      expect(errorMessage(await redemption)).toMatch(/not_found/);
    });
    expect(await grantOf(docId, user)).toBeUndefined();
  });

  it('revoking a link while it is being redeemed waits, then revokes the new grant', async () => {
    const [owner, user] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const token = await createLink(owner, docId, 'viewer');
    const linkId = await linkIdOf(docId);
    await withSessions(2, async ([redeemer, revoker]) => {
      await redeemer!.beginAs(user);
      await redeemer!.sql`select public.redeem_share_link(${token})`; // grant uncommitted

      await revoker!.beginAs(owner);
      const revocation = settle(revoker!.sql`select public.revoke_share_link(${linkId})`);
      await expectBlocked(revoker!, redeemer!);

      await redeemer!.commit();
      expect(await revocation).toBeNull();
      await revoker!.commit();
    });
    expect(await grantOf(docId, user)).toMatchObject({ source_link_id: linkId });
    expect((await grantOf(docId, user))!.revoked_at).not.toBeNull();
  });
});

describe('search_profiles', () => {
  it('search_profiles: exact email finds strangers (several if duplicated); names only match co-collaborators; max 10', async () => {
    const me = await createUser();
    const strangerEmail = uniqueEmail('stranger');
    const stranger = await createUser({ email: strangerEmail, name: `Zed ${runId}` });
    const twin = await createUser({ email: strangerEmail, ssoUser: true });
    const { docId } = await seedDocument(me);
    const search = async (q: string) => {
      const rows = await asUser(
        me,
        (tx) => tx<{ p: { id: string } }[]>`select public.search_profiles(${q}) as p`,
      );
      return rows.map((r) => r.p.id).sort();
    };
    expect(await search(strangerEmail.toUpperCase())).toEqual([stranger, twin].sort());
    expect(await search(`Zed ${runId}`)).toEqual([]);
    expect(await search(strangerEmail.slice(0, 12))).toEqual([]);

    const collaborators: string[] = [];
    for (let i = 0; i < 11; i++) {
      const id = await createUser({ name: `Quill ${runId} ${i}` });
      await seedGrant(docId, id, 'viewer');
      collaborators.push(id);
    }
    const found = await search(`quill ${runId}`);
    expect(found).toHaveLength(10);
    found.forEach((id) => expect(collaborators).toContain(id));
    expect(await search(`%`)).not.toContain(me);
    const [row] = await asUser(
      me,
      (tx) =>
        tx<{ p: Record<string, unknown> }[]>`select public.search_profiles(${strangerEmail}) as p`,
    );
    expect(Object.keys(row!.p).sort()).toEqual(['avatar_url', 'display_name', 'email', 'id']);
  });

  it('never returns the caller', async () => {
    const email = uniqueEmail('self');
    const me = await createUser({ email });
    const rows = await asUser(me, (tx) => tx`select public.search_profiles(${email}) as p`);
    expect(rows).toHaveLength(0);
  });
});

describe('authorize_copy', () => {
  it('authorize_copy: true for collaborators when allow_copies, owner-only when not, false for trashed documents and strangers', async () => {
    const [owner, viewer, stranger] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, viewer, 'viewer');
    const can = async (user: string) => {
      const [r] = await asUser(
        user,
        (tx) => tx<{ ok: boolean }[]>`select public.authorize_copy(${docId}) as ok`,
      );
      return r!.ok;
    };
    expect([await can(owner), await can(viewer), await can(stranger)]).toEqual([true, true, false]);
    await sql`update public.documents set allow_copies = false where id = ${docId}`;
    expect([await can(owner), await can(viewer)]).toEqual([true, false]);
    await sql`update public.documents set deleted_at = now() where id = ${docId}`;
    expect(await can(owner)).toBe(false);
  });
});

describe('RLS on sharing tables', () => {
  it('invites and share_links are visible only to the resource owner via RLS', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    await createLink(owner, docId, 'viewer');
    await createInvite(owner, docId, uniqueEmail('rls'), 'viewer');
    const counts = (user: string) =>
      asUser(user, async (tx) => [
        (await tx`select id from public.invites where resource_id = ${docId}`).length,
        (await tx`select id from public.share_links where resource_id = ${docId}`).length,
      ]);
    expect(await counts(owner)).toEqual([1, 1]);
    expect(await counts(editor)).toEqual([0, 0]);
  });
});

describe('create_invite email handling', () => {
  it('trims the email before matching', async () => {
    const owner = await createUser();
    const email = uniqueEmail('padded');
    const friend = await createUser({ email });
    const { docId } = await seedDocument(owner);
    const r = await createInvite(owner, docId, `  ${email}  `, 'viewer');
    expect(r.kind).toBe('grant');
    expect(await grantOf(docId, friend)).toMatchObject({ role: 'viewer' });
  });
});
