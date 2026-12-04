import { describe, expect, it } from 'vitest';
import { asUser, createUser, newId, seedDocument, seedGrant, sql } from './harness';
import { applyAs, mutation, pullAs } from './mutations';
import { deleteAccountData } from './rpcs';

/**
 * Writes only the tombstone columns, leaving the user's grants as they are: a state account
 * deletion never produces (it revokes them). For tests of the profile row itself and of
 * filters that must hold even then; anything else uses deleteAccountData.
 */
async function markTombstone(id: string) {
  await sql`update public.profiles
    set deleted_at = now(), display_name = 'Unknown user', avatar_url = null, email = null
    where id = ${id}`;
}

describe('profile tombstones', () => {
  it('a profile may drop its email only as a tombstone', async () => {
    const u = await createUser();
    await expect(sql`update public.profiles set email = null where id = ${u}`).rejects.toThrow(
      /profiles_email_unless_deleted/,
    );
    await markTombstone(u); // succeeds
  });

  it('a tombstoned caller is refused by apply_mutations, pull_changes and the sharing RPCs', async () => {
    const u = await createUser();
    const { docId } = await seedDocument(u);
    await deleteAccountData(u);
    await expect(
      applyAs(u, [
        await mutation('document.create', {
          id: await newId(),
          title: 'x',
          allowCopies: true,
          ownerGrantId: await newId(),
        }),
      ]),
    ).rejects.toThrow(/forbidden/);
    await expect(pullAs(u, 0)).rejects.toThrow(/forbidden/);
    await expect(
      asUser(u, (tx) => tx`select public.create_share_link(${docId}, 'viewer', null)`),
    ).rejects.toThrow(/forbidden/);
    await expect(asUser(u, (tx) => tx`select public.search_profiles('a')`)).rejects.toThrow(
      /forbidden/,
    );
  });

  it('a caller with no profile at all is refused', async () => {
    const ghost = await newId(); // a JWT sub with no profile row
    await expect(pullAs(ghost, 0)).rejects.toThrow(/forbidden/);
  });

  it('grant.set to a tombstoned principal is rejected invalid', async () => {
    const [owner, gone] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await deleteAccountData(gone);
    const [r] = await applyAs(owner, [
      await mutation('grant.set', {
        id: await newId(),
        resourceId: docId,
        principalId: gone,
        role: 'viewer',
      }),
    ]);
    expect(r).toMatchObject({ status: 'rejected', reason: 'invalid' });
  });

  it('search_profiles treats a backslash in the query literally', async () => {
    const [me, other] = [await createUser(), await createUser({ name: 'Back\\slash Person' })];
    const { docId } = await seedDocument(me);
    await seedGrant(docId, other, 'viewer'); // shared, so a name match is allowed
    const found = await asUser(me, (tx) => tx`select public.search_profiles(${'k\\s'}) as p`);
    expect(found).toHaveLength(1);
    const trailing = await asUser(me, (tx) => tx`select public.search_profiles(${'a\\'}) as p`);
    expect(trailing).toHaveLength(0);
  });

  it('search_profiles never returns a tombstone, even one still holding a live grant', async () => {
    const [me, gone] = [await createUser(), await createUser({ name: 'Zelda Tomb' })];
    const { docId } = await seedDocument(me);
    await seedGrant(docId, gone, 'viewer'); // live grant kept on purpose, to test the explicit filter
    await markTombstone(gone);
    const rows = await asUser(me, (tx) => tx`select public.search_profiles('Deleted') as p`);
    expect(rows).toHaveLength(0);
  });
});
