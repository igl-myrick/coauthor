import { describe, expect, it } from 'vitest';
import { createUser, newId, seedDocument, seedGrant, sql } from './harness';
import { currentCursor, pullAs } from './mutations';

async function horizon(): Promise<bigint> {
  const [r] = await sql<{ seq: string }[]>`select seq::text from public.sync_horizon`;
  return BigInt(r!.seq);
}

async function changeSeq(table: 'documents' | 'access_grants', id: string): Promise<bigint> {
  const [r] = await sql<{ seq: string }[]>`
    select change_seq::text as seq from ${sql('public.' + table)} where id = ${id}`;
  return BigInt(r!.seq);
}

describe('purge_expired_trash', () => {
  it('purge_expired_trash purges documents trashed over 30 days ago and leaves newer trash alone', async () => {
    const owner = await createUser();
    const old = await seedDocument(owner);
    const recent = await seedDocument(owner);
    await sql`update public.documents set deleted_at = now() - interval '31 days', deleted_by = ${owner} where id = ${old.docId}`;
    await sql`update public.documents set deleted_at = now() - interval '29 days', deleted_by = ${owner} where id = ${recent.docId}`;
    const [r] = await sql<{ n: number }[]>`select public.purge_expired_trash() as n`;
    expect(r!.n).toBeGreaterThanOrEqual(1);
    const rows = await sql<{ id: string; purged_at: Date | null }[]>`
      select id, purged_at from public.documents where id in (${old.docId}, ${recent.docId})`;
    const purged = Object.fromEntries(rows.map((d) => [d.id, d.purged_at !== null]));
    expect(purged).toEqual({ [old.docId]: true, [recent.docId]: false });
  });
});

describe('cleanup_tombstones', () => {
  it('cleanup_tombstones deletes old tombstones and applied_mutations and raises sync_horizon', async () => {
    const [owner, viewer] = [await createUser(), await createUser()];
    const purged = await seedDocument(owner);
    await sql`select public.purge_document(${purged.docId})`;
    await sql`update public.documents set purged_at = now() - interval '181 days' where id = ${purged.docId}`;
    const live = await seedDocument(owner);
    const revoked = await seedGrant(live.docId, viewer, 'viewer');
    await sql`update public.access_grants set revoked_at = now() - interval '181 days' where id = ${revoked}`;
    const [oldMutation, newMutation] = [await newId(), await newId()];
    await sql`
      insert into public.applied_mutations (mutation_id, user_id, applied_at, result) values
        (${oldMutation}, ${owner}, now() - interval '181 days', '{}'),
        (${newMutation}, ${owner}, now(), '{}')`;
    const highest = [
      await changeSeq('documents', purged.docId),
      await changeSeq('access_grants', purged.ownerGrantId),
      await changeSeq('access_grants', revoked),
    ].reduce((a, b) => (a > b ? a : b));

    const [r] = await sql<{ n: number }[]>`select public.cleanup_tombstones() as n`;
    expect(r!.n).toBeGreaterThanOrEqual(4); // document, its owner grant, revoked grant, mutation
    const [left] = await sql<{ docs: number; grants: number; muts: string[] }[]>`
      select (select count(*)::int from public.documents where id = ${purged.docId}) as docs,
             (select count(*)::int from public.access_grants
               where id in (${purged.ownerGrantId}, ${revoked})) as grants,
             array(select mutation_id::text from public.applied_mutations
               where mutation_id in (${oldMutation}, ${newMutation})) as muts`;
    expect(left).toEqual({ docs: 0, grants: 0, muts: [newMutation] });
    expect(await horizon()).toBeGreaterThanOrEqual(highest);
    // the live document and its owner grant are untouched
    const [kept] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.access_grants where id = ${live.ownerGrantId}`;
    expect(kept!.n).toBe(1);
  });

  it('cleanup_tombstones never lowers sync_horizon', async () => {
    const before = await horizon();
    const raised = BigInt(await currentCursor()) + 1000n;
    await sql`update public.sync_horizon set seq = ${raised.toString()}`;
    try {
      await sql`select public.cleanup_tombstones()`;
      expect(await horizon()).toBe(raised);
    } finally {
      await sql`update public.sync_horizon set seq = ${before.toString()}`;
    }
  });

  it('after cleanup, a pull from a cursor below the horizon returns reset_required', async () => {
    const [owner, viewer] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const cursor = await currentCursor();
    const grantId = await seedGrant(docId, viewer, 'viewer');
    await sql`update public.access_grants set revoked_at = now() - interval '181 days' where id = ${grantId}`;
    await sql`select public.cleanup_tombstones()`;
    expect(await pullAs(owner, cursor)).toEqual({ reset_required: true });
    expect('reset_required' in (await pullAs(owner, 0))).toBe(false);
  });
});

describe('pg_cron', () => {
  it('registers both pg_cron jobs with their schedules', async () => {
    const jobs = await sql<{ jobname: string; schedule: string; command: string }[]>`
      select jobname, schedule, command from cron.job where jobname like 'coauthor-%' order by jobname`;
    expect(jobs).toEqual([
      {
        jobname: 'coauthor-cleanup-tombstones',
        schedule: '45 3 * * *',
        command: 'select public.cleanup_tombstones()',
      },
      {
        jobname: 'coauthor-purge-expired-trash',
        schedule: '15 3 * * *',
        command: 'select public.purge_expired_trash()',
      },
    ]);
  });
});
