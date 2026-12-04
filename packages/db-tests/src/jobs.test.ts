// The scheduled jobs take their clock, retention and scope as arguments, so these tests
// pass a fixed "now" and their own documents and users instead of backdating rows, and
// can assert exactly what each run did.
import { describe, expect, it } from 'vitest';
import { createUser, rolledBack, seedDocument, seedGrant, sql } from './harness';
import { applyAs, currentCursor, mutation, pullAs } from './mutations';

type Cleanup = { grants: number; documents: number; applied_mutations: number; horizon: string };

async function horizon(): Promise<bigint> {
  const [r] = await sql<{ seq: string }[]>`select seq::text from public.sync_horizon`;
  return BigInt(r!.seq);
}

async function changeSeq(table: 'documents' | 'access_grants', id: string): Promise<bigint> {
  const [r] = await sql<{ seq: string }[]>`
    select change_seq::text as seq from ${sql('public.' + table)} where id = ${id}`;
  return BigInt(r!.seq);
}

async function trash(owner: string, docId: string): Promise<Date> {
  const [r] = await applyAs(owner, [await mutation('document.trash', { id: docId })]);
  expect(r!.status).toBe('applied');
  const [d] = await sql<{ deleted_at: Date }[]>`
    select deleted_at from public.documents where id = ${docId}`;
  return d!.deleted_at;
}

async function cleanup(
  now: Date,
  documentIds: readonly string[],
  userIds: readonly string[],
  retention = '180 days',
): Promise<Cleanup> {
  const [r] = await sql<Cleanup[]>`
    select grants, documents, applied_mutations, horizon::text
    from public.cleanup_tombstones(${now}::timestamptz, ${retention}::interval,
                                   ${documentIds}::uuid[], ${userIds}::uuid[])`;
  return r!;
}

async function dbNow(): Promise<Date> {
  const [r] = await sql<{ now: Date }[]>`select now() as now`;
  return r!.now;
}

const days = (from: Date, n: number) => new Date(from.getTime() + n * 24 * 60 * 60 * 1000);

describe('purge_expired_trash', () => {
  it('purges documents trashed before now - retention and leaves later trash alone', async () => {
    const owner = await createUser();
    const old = await seedDocument(owner);
    const recent = await seedDocument(owner);
    await trash(owner, old.docId);
    const recentTrashedAt = await trash(owner, recent.docId);

    // The cutoff is exactly when `recent` was trashed: `old` is before it, `recent` is not.
    const [r] = await sql<{ n: number }[]>`
      select public.purge_expired_trash(
        ${days(recentTrashedAt, 30)}::timestamptz, interval '30 days',
        ${[old.docId, recent.docId]}::uuid[]) as n`;
    expect(r!.n).toBe(1);
    const rows = await sql<{ id: string; purged_at: Date | null }[]>`
      select id, purged_at from public.documents where id in (${old.docId}, ${recent.docId})`;
    const purged = Object.fromEntries(rows.map((d) => [d.id, d.purged_at !== null]));
    expect(purged).toEqual({ [old.docId]: true, [recent.docId]: false });
  });

  it('touches nothing outside its scope', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const trashedAt = await trash(owner, docId);
    const [r] = await sql<{ n: number }[]>`
      select public.purge_expired_trash(
        ${days(trashedAt, 31)}::timestamptz, interval '30 days', '{}'::uuid[]) as n`;
    expect(r!.n).toBe(0);
  });

  it('requires now and retention', async () => {
    await expect(
      sql`select public.purge_expired_trash(null, interval '30 days', '{}'::uuid[])`,
    ).rejects.toThrow(/invalid/);
  });
});

describe('cleanup_tombstones', () => {
  it('deletes tombstones and applied_mutations older than the retention and raises sync_horizon', async () => {
    const [owner, viewer] = [await createUser(), await createUser()];
    const purged = await seedDocument(owner);
    await sql`select public.purge_document(${purged.docId})`;
    const live = await seedDocument(owner);
    const revoked = await seedGrant(live.docId, viewer, 'viewer');
    await applyAs(owner, [
      await mutation('grant.revoke', { resourceId: live.docId, principalId: viewer }),
    ]);
    const now = await dbNow();
    const scope = [[purged.docId, live.docId], [owner]] as const;

    // A day short of the retention period, nothing is old enough.
    const before = await horizon();
    expect(await cleanup(days(now, 179), ...scope)).toEqual({
      grants: 0,
      documents: 0,
      applied_mutations: 0,
      horizon: before.toString(),
    });

    const highest = [
      await changeSeq('documents', purged.docId),
      await changeSeq('access_grants', purged.ownerGrantId),
      await changeSeq('access_grants', revoked),
    ].reduce((a, b) => (a > b ? a : b));
    expect(await cleanup(days(now, 181), ...scope)).toEqual({
      grants: 2, // the purged document's owner grant, and the revoked grant
      documents: 1,
      applied_mutations: 1, // the grant.revoke
      horizon: (highest > before ? highest : before).toString(),
    });
    expect(await horizon()).toBe(highest > before ? highest : before);

    const [left] = await sql<{ docs: number; grants: string[] }[]>`
      select (select count(*)::int from public.documents where id = ${purged.docId}) as docs,
             array(select id::text from public.access_grants
               where id in (${purged.ownerGrantId}, ${revoked}, ${live.ownerGrantId})) as grants`;
    // The live document's owner grant is untouched.
    expect(left).toEqual({ docs: 0, grants: [live.ownerGrantId] });
  });

  it('never lowers sync_horizon', async () => {
    const raised = BigInt(await currentCursor()) + 1000n;
    const result = await rolledBack(async (tx) => {
      await tx`update public.sync_horizon set seq = ${raised.toString()}`;
      const [r] = await tx<{ horizon: string }[]>`
        select horizon::text from public.cleanup_tombstones(
          now(), interval '180 days', '{}'::uuid[], '{}'::uuid[])`;
      return r!.horizon;
    });
    expect(result).toBe(raised.toString());
  });

  it('after cleanup, a pull from a cursor below the horizon returns reset_required', async () => {
    const [owner, viewer] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    const cursor = await currentCursor();
    await seedGrant(docId, viewer, 'viewer');
    await applyAs(owner, [
      await mutation('grant.revoke', { resourceId: docId, principalId: viewer }),
    ]);
    const now = await dbNow();
    expect(await cleanup(days(now, 181), [docId], [])).toMatchObject({ grants: 1 });
    expect(await pullAs(owner, cursor)).toEqual({ reset_required: true });
    expect('reset_required' in (await pullAs(owner, 0))).toBe(false);
  });

  it('requires now and retention', async () => {
    await expect(
      sql`select public.cleanup_tombstones(now(), null, '{}'::uuid[], '{}'::uuid[])`,
    ).rejects.toThrow(/invalid/);
  });
});

describe('pg_cron', () => {
  it('registers both pg_cron jobs, passing now() and the retention periods', async () => {
    const jobs = await sql<{ jobname: string; schedule: string; command: string }[]>`
      select jobname, schedule, command from cron.job where jobname like 'coauthor-%' order by jobname`;
    expect(jobs).toEqual([
      {
        jobname: 'coauthor-cleanup-tombstones',
        schedule: '45 3 * * *',
        command: "select public.cleanup_tombstones(now(), interval '180 days')",
      },
      {
        jobname: 'coauthor-purge-expired-trash',
        schedule: '15 3 * * *',
        command: "select public.purge_expired_trash(now(), interval '30 days')",
      },
    ]);
  });

  it('the cron commands run', async () => {
    // Inside a rolled-back transaction: unscoped, they act on the whole database.
    await rolledBack(async (tx) => {
      const jobs = await tx<{ command: string }[]>`
        select command from cron.job where jobname like 'coauthor-%'`;
      for (const { command } of jobs) await tx.unsafe(command);
    });
  });
});
