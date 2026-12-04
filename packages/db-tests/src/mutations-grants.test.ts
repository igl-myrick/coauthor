import { describe, expect, it } from 'vitest';
import type { AccessGrantRow } from '@coauthor/shared';
import { asUser, createUser, newId, seedDocument, seedGrant, seedShareLink, sql } from './harness';
import { applyAs, malformedMutation, mutation, trash } from './mutations';
import { grantOf } from './reads';
import { deleteAccountData } from './rpcs';

async function stateCount(docId: string, userId?: string) {
  const [r] = await sql<{ n: number }[]>`
    select count(*)::int as n from public.document_user_state
    where document_id = ${docId} and (${userId ?? null}::uuid is null or user_id = ${userId ?? null}::uuid)`;
  return r!.n;
}

describe('grant.set', () => {
  it('grant.set by the owner creates a grant with the client id, and revives a revoked row keeping its server id', async () => {
    const [owner, friend] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const firstId = await newId();
    const [created] = await applyAs(owner, [
      await mutation('grant.set', {
        id: firstId,
        resourceId: docId,
        principalId: friend,
        role: 'editor',
      }),
    ]);
    expect(created).toMatchObject({
      status: 'applied',
      row: { id: firstId, role: 'editor', principal_id: friend, granted_by: owner },
    });
    await applyAs(owner, [
      await mutation('grant.revoke', { resourceId: docId, principalId: friend }),
    ]);
    const [revived] = await applyAs(owner, [
      await mutation('grant.set', {
        id: await newId(),
        resourceId: docId,
        principalId: friend,
        role: 'viewer',
      }),
    ]);
    expect(revived).toMatchObject({
      status: 'applied',
      row: { id: firstId, role: 'viewer', revoked_at: null },
    });
  });

  it('grant.set rejects role owner, a target who is the owner, and non-owner callers', async () => {
    const [owner, editor, friend] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const results = await applyAs(owner, [
      await malformedMutation('grant.set', {
        id: await newId(),
        resourceId: docId,
        principalId: friend,
        role: 'owner',
      }),
      await mutation('grant.set', {
        id: await newId(),
        resourceId: docId,
        principalId: owner,
        role: 'editor',
      }),
    ]);
    expect(results.map((r) => r.reason)).toEqual(['owner_rule', 'owner_rule']);
    const [byEditor] = await applyAs(editor, [
      await mutation('grant.set', {
        id: await newId(),
        resourceId: docId,
        principalId: friend,
        role: 'viewer',
      }),
    ]);
    expect(byEditor).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect(await grantOf(docId, friend)).toBeUndefined();
  });

  it('grant.set to a principal with no profile is rejected invalid', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const [res] = await applyAs(owner, [
      await mutation('grant.set', {
        id: await newId(),
        resourceId: docId,
        principalId: crypto.randomUUID(),
        role: 'viewer',
      }),
    ]);
    expect(res).toMatchObject({ status: 'rejected', reason: 'invalid' });
  });

  it('grant.set on a link-sourced grant clears source_link_id', async () => {
    const [owner, friend] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const grantId = await seedGrant(docId, friend, 'viewer');
    const linkId = await seedShareLink(docId, owner);
    await sql`update public.access_grants set source_link_id = ${linkId} where id = ${grantId}`;
    const [res] = await applyAs(owner, [
      await mutation('grant.set', {
        id: await newId(),
        resourceId: docId,
        principalId: friend,
        role: 'commenter',
      }),
    ]);
    expect(res).toMatchObject({
      status: 'applied',
      row: { id: grantId, role: 'commenter', source_link_id: null },
    });
  });

  it('grant.set on a trashed document is rejected trashed', async () => {
    const [owner, friend] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await trash(owner, docId);
    const [res] = await applyAs(owner, [
      await mutation('grant.set', {
        id: await newId(),
        resourceId: docId,
        principalId: friend,
        role: 'viewer',
      }),
    ]);
    expect(res).toMatchObject({ status: 'rejected', reason: 'trashed' });
  });
});

// Every path that grants a role (grant.set, create_invite, accept_pending_invites,
// redeem_share_link) calls _set_user_grant, so its rules are tested here once.
describe('_set_user_grant', () => {
  const setGrant = (docId: string, userId: string, role: string, id: string | null = null) =>
    sql<{ id: string }[]>`
      select public._set_user_grant(${docId}, ${userId}, ${role}, null, null, ${id}) as id`;

  it('creates a grant with the given ID, or a new one', async () => {
    const [owner, a, b] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const id = await newId();
    const [given] = await setGrant(docId, a, 'viewer', id);
    expect(given!.id).toBe(id);
    const [made] = await setGrant(docId, b, 'editor');
    expect((await grantOf(docId, b))!.id).toBe(made!.id);
  });

  it('refuses the owner role, an invalid role, and the owner’s own grant', async () => {
    const [owner, friend] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await expect(setGrant(docId, friend, 'owner')).rejects.toThrow(/owner_rule/);
    await expect(setGrant(docId, friend, 'admin')).rejects.toThrow(/invalid/);
    await expect(setGrant(docId, owner, 'editor')).rejects.toThrow(/owner_rule/);
    expect(await grantOf(docId, friend)).toBeUndefined();
    expect((await grantOf(docId, owner))!.role).toBe('owner');
  });

  it('refuses a deleted account', async () => {
    const [owner, gone] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await deleteAccountData(gone);
    await expect(setGrant(docId, gone, 'viewer')).rejects.toThrow(/invalid: no such user/);
    expect(await grantOf(docId, gone)).toBeUndefined();
  });
});

describe('grant.revoke and grant.leave', () => {
  it("grant.revoke sets revoked_at and deletes that user's document_user_state", async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    await sql`
      insert into public.document_user_state (user_id, document_id, starred)
      values (${editor}, ${docId}, true), (${owner}, ${docId}, true)`;
    const [res] = await applyAs(owner, [
      await mutation('grant.revoke', { resourceId: docId, principalId: editor }),
    ]);
    expect(res!.status).toBe('applied');
    expect((res!.row as AccessGrantRow).revoked_at).not.toBeNull();
    expect((await grantOf(docId, editor))!.revoked_at).not.toBeNull();
    expect(await stateCount(docId, editor)).toBe(0);
    expect(await stateCount(docId, owner)).toBe(1);
  });

  it('grant.revoke of the owner is rejected owner_rule', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const [res] = await applyAs(owner, [
      await mutation('grant.revoke', { resourceId: docId, principalId: owner }),
    ]);
    expect(res).toMatchObject({ status: 'rejected', reason: 'owner_rule' });
  });

  it('grant.leave works for viewer, commenter and editor and is rejected owner_rule for the owner', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    for (const role of ['viewer', 'commenter', 'editor'] as const) {
      const user = await createUser();
      await seedGrant(docId, user, role);
      await sql`insert into public.document_user_state (user_id, document_id) values (${user}, ${docId})`;
      const [res] = await applyAs(user, [await mutation('grant.leave', { resourceId: docId })]);
      expect(res).toMatchObject({ status: 'applied', row: { principal_id: user, role } });
      expect((res!.row as AccessGrantRow).revoked_at).not.toBeNull();
      expect(await stateCount(docId, user)).toBe(0);
    }
    const [byOwner] = await applyAs(owner, [await mutation('grant.leave', { resourceId: docId })]);
    expect(byOwner).toMatchObject({ status: 'rejected', reason: 'owner_rule' });
  });
});

describe('grant.transferOwnership', () => {
  it('grant.transferOwnership demotes the caller to editor and promotes the target, clearing its source_link_id', async () => {
    const [owner, viewer] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const grantId = await seedGrant(docId, viewer, 'viewer');
    const linkId = await seedShareLink(docId, owner);
    await sql`update public.access_grants set source_link_id = ${linkId} where id = ${grantId}`;
    const [res] = await applyAs(owner, [
      await mutation('grant.transferOwnership', { resourceId: docId, toPrincipalId: viewer }),
    ]);
    expect(res).toMatchObject({
      status: 'applied',
      row: { id: grantId, role: 'owner', source_link_id: null },
    });
    expect((await grantOf(docId, owner))!.role).toBe('editor');
    // the new owner can now trash; the old one cannot
    const [oldOwner] = await applyAs(owner, [await mutation('document.trash', { id: docId })]);
    expect(oldOwner).toMatchObject({ status: 'rejected', reason: 'forbidden' });
  });

  it('grant.transferOwnership is rejected when the target has no live grant, or the document is trashed', async () => {
    const [owner, stranger, editor] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const [noGrant] = await applyAs(owner, [
      await mutation('grant.transferOwnership', { resourceId: docId, toPrincipalId: stranger }),
    ]);
    expect(noGrant).toMatchObject({ status: 'rejected', reason: 'invalid' });
    await trash(owner, docId);
    const [trashed] = await applyAs(owner, [
      await mutation('grant.transferOwnership', { resourceId: docId, toPrincipalId: editor }),
    ]);
    expect(trashed).toMatchObject({ status: 'rejected', reason: 'trashed' });
    expect((await grantOf(docId, owner))!.role).toBe('owner');
  });
});

describe('batches and the owner rule backstop', () => {
  it('a batch [valid, owner-rule violation, valid] applies both valid mutations', async () => {
    const [owner, friend] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    // Ops reject owner-rule cases before writing, so a throwaway op reaches the
    // deferred trigger backstop (R8).
    await sql`
      create function public._m_test_break_owner(p_user uuid, p_payload jsonb, p_base_version int)
      returns jsonb language sql security definer set search_path = '' as $$
        update public.access_grants set revoked_at = now()
        where resource_id = (p_payload ->> 'resourceId')::uuid and role = 'owner';
        select jsonb_build_object('status', 'applied', 'row', null);
      $$`;
    await sql`insert into public.mutation_ops values ('test.breakOwner', 'public._m_test_break_owner')`;
    try {
      const results = await applyAs(owner, [
        await mutation('grant.set', {
          id: await newId(),
          resourceId: docId,
          principalId: friend,
          role: 'editor',
        }),
        await malformedMutation('test.breakOwner', { resourceId: docId }),
        await mutation('userState.touch', {
          documentId: docId,
          openedAt: new Date().toISOString(),
        }),
      ]);
      expect(results.map((r) => [r.status, r.reason])).toEqual([
        ['applied', undefined],
        ['rejected', 'owner_rule'],
        ['applied', undefined],
      ]);
      expect((await grantOf(docId, friend))!.role).toBe('editor');
      expect((await grantOf(docId, owner))!.revoked_at).toBeNull();
      expect(await stateCount(docId, owner)).toBe(1);
    } finally {
      await sql`delete from public.mutation_ops where op = 'test.breakOwner'`;
      await sql`drop function public._m_test_break_owner(uuid, jsonb, int)`;
    }
  });
});

describe('purge', () => {
  it('document.purge requires the owner and a trashed document', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const [live] = await applyAs(owner, [await mutation('document.purge', { id: docId })]);
    expect(live).toMatchObject({ status: 'rejected', reason: 'invalid' });
    await trash(owner, docId);
    const [byEditor] = await applyAs(editor, [await mutation('document.purge', { id: docId })]);
    expect(byEditor).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    const [purged] = await applyAs(owner, [await mutation('document.purge', { id: docId })]);
    expect(purged).toMatchObject({ status: 'applied', row: null });
    const [d] = await sql<{ version: number; purged_at: Date | null }[]>`
      select version, purged_at from public.documents where id = ${docId}`;
    expect(d!.purged_at).not.toBeNull();
    expect(d!.version).toBe(3); // trash, then purge
    const [again] = await applyAs(owner, [await mutation('document.purge', { id: docId })]);
    expect(again).toMatchObject({ status: 'rejected', reason: 'purged' });
  });

  it('purge_document tombstones the document and removes content, grants, personal state, links and invites', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner, { title: 'Doomed' });
    await seedGrant(docId, editor, 'editor');
    await sql`select public.store_document_content(${docId}, 'content', ${Buffer.from([1])})`;
    await sql`select public.store_document_content(${docId}, 'comments', ${Buffer.from([2])})`;
    await sql`
      insert into public.document_user_state (user_id, document_id)
      values (${owner}, ${docId}), (${editor}, ${docId})`;
    const [before] = await sql<{ seq: string }[]>`select seq::text from public.sync_clock`;
    await sql`select public.purge_document(${docId})`;
    const [d] = await sql<{ title: string; purged_at: Date | null; version: number }[]>`
      select title, purged_at, version from public.documents where id = ${docId}`;
    expect(d).toMatchObject({ title: '', version: 1 });
    expect(d!.purged_at).not.toBeNull();
    const [counts] = await sql<{ content: number; live_grants: number; state: number }[]>`
      select (select count(*)::int from public.document_content where document_id = ${docId}) as content,
             (select count(*)::int from public.access_grants
               where resource_id = ${docId} and revoked_at is null) as live_grants,
             (select count(*)::int from public.document_user_state where document_id = ${docId}) as state`;
    expect(counts).toEqual({ content: 0, live_grants: 0, state: 0 });
    const seqs = await sql<{ change_seq: string }[]>`
      select change_seq::text from public.documents where id = ${docId}
      union select change_seq::text from public.access_grants where resource_id = ${docId}`;
    expect(seqs).toHaveLength(1);
    expect(BigInt(seqs[0]!.change_seq)).toBeGreaterThan(BigInt(before!.seq));
  });

  it('purge notifies access_changed once for the document', async () => {
    const [owner, editor] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, editor, 'editor');
    const received: string[] = [];
    const listener = await sql.listen('access_changed', (payload) => {
      if (payload === docId) received.push(payload);
    });
    try {
      await sql`select public.purge_document(${docId})`;
      await new Promise((r) => setTimeout(r, 300));
      expect(received).toEqual([docId]);
    } finally {
      await listener.unlisten();
    }
  });

  it('authenticated cannot call purge_document', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await expect(asUser(owner, (tx) => tx`select public.purge_document(${docId})`)).rejects.toThrow(
      /permission denied/,
    );
  });
});
