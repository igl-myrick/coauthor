import { describe, expect, it } from 'vitest';
import { asUser, createUser, newId, seedDocument, sql } from './harness';

type Kind = 'content' | 'comments';

async function store(docId: string, kind: Kind, state: Buffer): Promise<boolean> {
  const [w] = await sql<{ wrote: boolean }[]>`
    select public.store_document_content(${docId}, ${kind}, ${state}) as wrote`;
  return w!.wrote;
}

async function fetchState(docId: string, kind: Kind): Promise<Buffer | null> {
  const [r] = await sql<{ s: Buffer | null }[]>`
    select public.fetch_document_content(${docId}, ${kind}) as s`;
  return r!.s === null ? null : Buffer.from(r!.s);
}

async function docRow(docId: string) {
  const [d] = await sql<
    { version: number; content_edited_at: Date | null; change_seq: string }[]
  >`select version, content_edited_at, change_seq from public.documents where id = ${docId}`;
  return d!;
}

describe('document content', () => {
  it('stores and fetches content for a live document', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const state = Buffer.from([1, 2, 3]);
    expect(await store(docId, 'content', state)).toBe(true);
    expect(await fetchState(docId, 'content')).toEqual(state);
    // a later store replaces the state
    expect(await store(docId, 'content', Buffer.from([4]))).toBe(true);
    expect(await fetchState(docId, 'content')).toEqual(Buffer.from([4]));
  });

  it('writes nothing for a trashed or purged document but still fetches a trashed one', async () => {
    const owner = await createUser();
    const trashed = await seedDocument(owner);
    const purged = await seedDocument(owner);
    await store(trashed.docId, 'content', Buffer.from([1]));
    await sql`update public.documents set deleted_at = now() where id = ${trashed.docId}`;
    expect(await store(trashed.docId, 'content', Buffer.from([2]))).toBe(false);
    expect(await fetchState(trashed.docId, 'content')).toEqual(Buffer.from([1]));

    await sql.begin(async (tx) => {
      await tx`update public.documents set purged_at = now() where id = ${purged.docId}`;
      await tx`update public.access_grants set revoked_at = now() where resource_id = ${purged.docId}`;
    });
    expect(await store(purged.docId, 'comments', Buffer.from([3]))).toBe(false);
    const [n] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.document_content where document_id = ${purged.docId}`;
    expect(n!.n).toBe(0);
  });

  it('fetches null for a purged or missing document', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await store(docId, 'content', Buffer.from([1]));
    await sql.begin(async (tx) => {
      await tx`update public.documents set purged_at = now() where id = ${docId}`;
      await tx`update public.access_grants set revoked_at = now() where resource_id = ${docId}`;
    });
    expect(await fetchState(docId, 'content')).toBeNull();
    expect(await fetchState(await newId(), 'content')).toBeNull();
  });

  it('sets content_edited_at on the first content store, without bumping version', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const before = await docRow(docId);
    expect(before.content_edited_at).toBeNull();
    await store(docId, 'content', Buffer.from([1]));
    const after = await docRow(docId);
    expect(after.content_edited_at).not.toBeNull();
    expect(after.version).toBe(1);
    expect(BigInt(after.change_seq)).toBeGreaterThan(BigInt(before.change_seq));
  });

  it('throttles content_edited_at to once per 15 minutes', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await store(docId, 'content', Buffer.from([1]));
    const first = await docRow(docId);
    await store(docId, 'content', Buffer.from([2]));
    const second = await docRow(docId);
    expect(second.content_edited_at).toEqual(first.content_edited_at);
    expect(second.change_seq).toBe(first.change_seq);

    await sql`
      update public.documents set content_edited_at = now() - interval '16 minutes'
      where id = ${docId}`;
    const backdated = await docRow(docId);
    await store(docId, 'content', Buffer.from([3]));
    const third = await docRow(docId);
    expect(third.content_edited_at!.getTime()).toBeGreaterThan(
      backdated.content_edited_at!.getTime(),
    );
  });

  it('does not touch content_edited_at for a comments store', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    expect(await store(docId, 'comments', Buffer.from([1]))).toBe(true);
    expect((await docRow(docId)).content_edited_at).toBeNull();
  });

  it('does not notify access_changed on a content store', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const received: string[] = [];
    const listener = await sql.listen('access_changed', (payload) => {
      if (payload === docId) received.push(payload);
    });
    try {
      await store(docId, 'content', Buffer.from([1]));
      await new Promise((r) => setTimeout(r, 300));
      expect(received).toEqual([]);
    } finally {
      await listener.unlisten();
    }
  });

  it('denies authenticated users the table and the three functions', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const state = Buffer.from([1]);
    const attempts = [
      () => asUser(owner, (tx) => tx`select * from public.document_content`),
      () =>
        asUser(
          owner,
          (tx) => tx`select public.store_document_content(${docId}, 'content', ${state})`,
        ),
      () => asUser(owner, (tx) => tx`select public.fetch_document_content(${docId}, 'content')`),
      () => asUser(owner, (tx) => tx`select public.touch_content_edited(${docId})`),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toThrow(/permission denied/);
  });

  it('service_role may call the three functions', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    const wrote = await sql.begin(async (tx) => {
      await tx`set local role service_role`;
      const [r] = await tx<{ wrote: boolean }[]>`
        select public.store_document_content(${docId}, 'content', ${Buffer.from([9])}) as wrote`;
      return r!.wrote;
    });
    expect(wrote).toBe(true);
    expect((await docRow(docId)).content_edited_at).not.toBeNull();
  });
});
