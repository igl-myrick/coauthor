// The access rule (ADR 0002): who can access a document, and whose profiles they can see,
// is stated once, in private.access and private.profile_visibility. Pull and RLS both read
// it, so for any state the RPCs can produce, a user's full pull holds exactly the rows RLS
// lets them select.
import { beforeAll, describe, expect, it } from 'vitest';
import { asUser, createUser, newId, sql } from './harness';
import type { MutationOp, MutationPayloads, PullPage, Role } from '@coauthor/shared';
import { applyAs, mutation, pullAllAs } from './mutations';

async function apply<Op extends MutationOp>(userId: string, op: Op, payload: MutationPayloads[Op]) {
  const [r] = await applyAs(userId, [await mutation(op, payload)]);
  expect(r!.status, `${op} as ${userId}`).toBe('applied');
}

async function createDoc(owner: string): Promise<string> {
  const id = await newId();
  await apply(owner, 'document.create', {
    id,
    title: 'Doc',
    allowCopies: true,
    ownerGrantId: await newId(),
  });
  return id;
}

async function share(owner: string, docId: string, user: string, role: Exclude<Role, 'owner'>) {
  await apply(owner, 'grant.set', {
    id: await newId(),
    resourceId: docId,
    principalId: user,
    role,
  });
}

const sorted = (xs: string[]) => [...new Set(xs)].sort();

type World = {
  users: Record<
    'owner' | 'editor' | 'leaver' | 'revoked' | 'formerOwner' | 'viewer' | 'outsider' | 'sharer',
    string
  >;
  deleted: string;
  docs: string[];
};

// Every state below is made through apply_mutations and delete_account_data, so it is
// one a real client can reach.
async function buildWorld(): Promise<World> {
  const [owner, editor, leaver, revoked, formerOwner, viewer, outsider, sharer, deleted] =
    await Promise.all(Array.from({ length: 9 }, () => createUser()));

  // doc1: live and shared; one collaborator left, one was revoked, one deleted their account.
  const doc1 = await createDoc(owner!);
  await share(owner!, doc1, editor!, 'editor');
  await share(owner!, doc1, leaver!, 'viewer');
  await share(owner!, doc1, revoked!, 'viewer');
  await share(owner!, doc1, deleted!, 'commenter');
  await apply(leaver!, 'grant.leave', { resourceId: doc1 });
  await apply(owner!, 'grant.revoke', { resourceId: doc1, principalId: revoked! });
  await sql`select public.delete_account_data(${deleted!})`;

  // doc2: its creator shared it, transferred it, then left.
  const doc2 = await createDoc(formerOwner!);
  await share(formerOwner!, doc2, viewer!, 'viewer');
  await share(formerOwner!, doc2, owner!, 'editor');
  await apply(formerOwner!, 'grant.transferOwnership', {
    resourceId: doc2,
    toPrincipalId: owner!,
  });
  await apply(formerOwner!, 'grant.leave', { resourceId: doc2 });

  // doc3: trashed, with a collaborator.
  const doc3 = await createDoc(owner!);
  await share(owner!, doc3, editor!, 'editor');
  await apply(owner!, 'document.trash', { id: doc3 });

  // doc4: purged by its owner.
  const doc4 = await createDoc(editor!);
  await share(editor!, doc4, owner!, 'viewer');
  await apply(editor!, 'document.trash', { id: doc4 });
  await apply(editor!, 'document.purge', { id: doc4 });

  // doc5: the outsider was shared in and then revoked, so all they keep is their own
  // revoked grant, which names its sharer as granted_by.
  const doc5 = await createDoc(sharer!);
  await share(sharer!, doc5, outsider!, 'viewer');
  await apply(sharer!, 'grant.revoke', { resourceId: doc5, principalId: outsider! });

  return {
    users: {
      owner: owner!,
      editor: editor!,
      leaver: leaver!,
      revoked: revoked!,
      formerOwner: formerOwner!,
      viewer: viewer!,
      outsider: outsider!,
      sharer: sharer!,
    },
    deleted: deleted!,
    docs: [doc1, doc2, doc3, doc4, doc5],
  };
}

type Visible = { documents: string[]; grants: string[]; profiles: string[] };

async function visibleThroughRls(userId: string, world: World): Promise<Visible> {
  const everyone = [...Object.values(world.users), world.deleted];
  return asUser(userId, async (tx) => {
    const documents = await tx<{ id: string }[]>`
      select id from public.documents where id in ${tx(world.docs)}`;
    const grants = await tx<{ id: string }[]>`
      select id from public.access_grants where resource_id in ${tx(world.docs)}`;
    const profiles = await tx<{ id: string }[]>`
      select id from public.profiles where id in ${tx(everyone)}`;
    return {
      documents: sorted(documents.map((r) => r.id)),
      grants: sorted(grants.map((r) => r.id)),
      profiles: sorted(profiles.map((r) => r.id)),
    };
  });
}

function visibleThroughPull(page: PullPage): Visible {
  return {
    documents: sorted(page.documents.map((r) => r.id)),
    grants: sorted(page.grants.map((r) => r.id)),
    profiles: sorted(page.profiles.map((r) => r.id)),
  };
}

describe('the access rule', () => {
  let world: World;
  beforeAll(async () => {
    world = await buildWorld();
  });

  it("every user's full pull holds exactly what RLS lets them select", async () => {
    for (const [name, userId] of Object.entries(world.users)) {
      const pulled = visibleThroughPull(await pullAllAs(userId, 0));
      const selectable = await visibleThroughRls(userId, world);
      expect(pulled, `pull and RLS disagree for ${name}`).toEqual(selectable);
    }
  });

  it('collaborators see the profiles of everyone named on a document they can access', async () => {
    const { owner, editor, leaver, revoked } = world.users;
    const { profiles } = await visibleThroughRls(editor, world);
    // Those who left, were revoked, or deleted their account stay named on doc1. The
    // editor has no access to doc2, so nobody named only there is visible.
    expect(profiles).toEqual(sorted([owner, editor, leaver, revoked, world.deleted]));
  });

  it('a profile tombstone reaches current collaborators as an "Unknown user"', async () => {
    const page = await pullAllAs(world.users.editor, 0);
    expect(page.profiles).toContainEqual(
      expect.objectContaining({ id: world.deleted, display_name: 'Unknown user', email: null }),
    );
  });

  it('someone who lost access no longer sees the profiles named on that document', async () => {
    const { leaver, revoked } = world.users;
    expect((await visibleThroughRls(leaver, world)).profiles).toEqual([leaver]);
    expect((await visibleThroughRls(revoked, world)).profiles).toEqual([revoked]);
  });

  it("a revoked user's own grant does not keep its sharer's profile visible", async () => {
    const { outsider } = world.users;
    const rls = await visibleThroughRls(outsider, world);
    expect(rls.grants).toHaveLength(1);
    expect(rls.profiles).toEqual([outsider]);
  });

  it("names the grant's sharer even when the sharer holds no grant on the document", async () => {
    // A sharer's grant row is hard-deleted 180 days after they leave (spec §6.5), so
    // granted_by is then the only thing that names them. Runs last: it changes the world.
    const { owner, viewer, formerOwner } = world.users;
    const doc = world.docs[1]!;
    await sql`
      delete from public.access_grants
      where resource_id = ${doc} and principal_id = ${formerOwner}`;
    const page = await pullAllAs(viewer, 0);
    expect(visibleThroughPull(page).profiles).toEqual(sorted([owner, viewer, formerOwner]));
    expect((await visibleThroughRls(viewer, world)).profiles).toEqual(
      sorted([owner, viewer, formerOwner]),
    );
  });
});

describe('the access rule stays inlinable (ADR 0002)', () => {
  it('private.access and private.profile_visibility are views', async () => {
    const rows = await sql<{ relname: string; relkind: string }[]>`
      select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'private' and c.relname in ('access', 'profile_visibility')
      order by c.relname`;
    expect(rows).toEqual([
      { relname: 'access', relkind: 'v' },
      { relname: 'profile_visibility', relkind: 'v' },
    ]);
  });

  it('a role lookup plans as an index scan on access_grants, not a function call', async () => {
    const [user, doc] = [await newId(), await newId()];
    const plan = await sql.begin(async (tx) => {
      await tx`set local enable_seqscan = off`;
      return tx<{ 'QUERY PLAN': string }[]>`
        explain select role from private.access
        where user_id = ${user}::uuid and resource_type = 'document' and resource_id = ${doc}::uuid`;
    });
    const text = plan.map((r) => r['QUERY PLAN']).join('\n');
    expect(text).toMatch(/Index (Only )?Scan .*access_grants/);
    expect(text).not.toMatch(/Function Scan/);
  });
});
