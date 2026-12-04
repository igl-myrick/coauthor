// Which reason wins when a write fails for several at once. Every op on an existing
// document checks in this order: the payload (invalid), the document (not_found, purged),
// the caller's role (forbidden), then the document's state (trashed), then the op's own
// rules. So a caller without access never learns that a document is trashed. A purged
// document is purged only to its owner and former collaborators, who may hold it
// locally; to anyone else it is not_found, like a missing one.
import { describe, expect, it } from 'vitest';
import type { PushEntry, RejectionReason } from '@coauthor/shared';
import { asUser, createUser, newId, seedDocument, seedGrant, sql } from './harness';
import { applyAs, malformedMutation, mutation, trash } from './mutations';
import { createInvite, createLink } from './rpcs';

/** One of each op except document.create, all naming the document `docId`. */
async function everyOpOn(docId: string, otherUser: string): Promise<PushEntry[]> {
  const now = new Date().toISOString();
  return [
    await mutation('document.update', { id: docId, patch: { title: 'New title' } }),
    await mutation('document.trash', { id: docId }),
    await mutation('document.restore', { id: docId }),
    await mutation('document.purge', { id: docId }),
    await mutation('grant.set', {
      id: await newId(),
      resourceId: docId,
      principalId: otherUser,
      role: 'viewer',
    }),
    await mutation('grant.revoke', { resourceId: docId, principalId: otherUser }),
    await mutation('grant.leave', { resourceId: docId }),
    await mutation('grant.transferOwnership', { resourceId: docId, toPrincipalId: otherUser }),
    await mutation('userState.set', { documentId: docId, starred: true, starredChangedAt: now }),
    await mutation('userState.touch', { documentId: docId, openedAt: now }),
  ];
}

async function reasons(
  userId: string,
  batch: PushEntry[],
): Promise<(RejectionReason | undefined)[]> {
  const results = await applyAs(userId, batch);
  return results.map((r) => r.reason);
}

const tenTimes = (reason: RejectionReason) => Array<RejectionReason>(10).fill(reason);

describe('reason precedence in apply_mutations', () => {
  it('a caller without access gets forbidden on a trashed document, never trashed', async () => {
    const [owner, stranger, other] = [await createUser(), await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, other, 'editor');
    await trash(owner, docId);
    expect(await reasons(stranger, await everyOpOn(docId, other))).toEqual(tenTimes('forbidden'));
  });

  it('a missing document is not_found for every op', async () => {
    const [user, other] = [await createUser(), await createUser()];
    expect(await reasons(user, await everyOpOn(await newId(), other))).toEqual(
      tenTimes('not_found'),
    );
  });

  it('a purged document is purged to its owner and former collaborators, not_found to strangers', async () => {
    const [owner, former, stranger, other] = [
      await createUser(),
      await createUser(),
      await createUser(),
      await createUser(),
    ];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, former, 'editor');
    await sql`select public.purge_document(${docId})`;
    expect(await reasons(owner, await everyOpOn(docId, other))).toEqual(tenTimes('purged'));
    expect(await reasons(former, await everyOpOn(docId, other))).toEqual(tenTimes('purged'));
    expect(await reasons(stranger, await everyOpOn(docId, other))).toEqual(tenTimes('not_found'));
  });

  it('a purged document is not_found to strangers in the sharing RPCs too', async () => {
    const [owner, stranger] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await sql`select public.purge_document(${docId})`;
    await expect(createInvite(stranger, docId, 'a@example.com', 'viewer')).rejects.toThrow(
      /^not_found/,
    );
    await expect(createLink(stranger, docId, 'viewer')).rejects.toThrow(/^not_found/);
    await expect(createLink(owner, docId, 'viewer')).rejects.toThrow(/^purged/);
  });

  it('an invalid payload wins over a missing document', async () => {
    const user = await createUser();
    const [r] = await applyAs(user, [
      await malformedMutation('document.update', { id: await newId(), patch: {} }),
    ]);
    expect(r).toMatchObject({ status: 'rejected', reason: 'invalid' });
  });

  it('on a trashed document, the role is checked before the trash', async () => {
    const [owner, viewer] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, viewer, 'viewer');
    await trash(owner, docId);
    const rename = await mutation('document.update', { id: docId, patch: { title: 'X' } });
    const star = await mutation('userState.set', {
      documentId: docId,
      starred: true,
      starredChangedAt: new Date().toISOString(),
    });
    // A viewer may not rename at all, so that is the reason; starring is theirs to do,
    // so the trash is.
    expect(await reasons(viewer, [rename, star])).toEqual(['forbidden', 'trashed']);
    expect(
      await reasons(owner, [
        await mutation('document.update', { id: docId, patch: { title: 'X' } }),
      ]),
    ).toEqual(['trashed']);
  });
});

describe('reason precedence in the sharing RPCs', () => {
  const rejection = (p: Promise<unknown>) =>
    p.then(
      () => 'resolved',
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );

  it('a non-owner gets forbidden on a trashed document, never trashed', async () => {
    const [owner, stranger] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await trash(owner, docId);
    expect(await rejection(createInvite(stranger, docId, 'a@example.com', 'viewer'))).toMatch(
      /^forbidden/,
    );
    expect(await rejection(createLink(stranger, docId, 'viewer'))).toMatch(/^forbidden/);
    for (const list of ['list_invites', 'list_share_links'] as const) {
      expect(
        await rejection(asUser(stranger, (tx) => tx`select public.${tx.unsafe(list)}(${docId})`)),
      ).toMatch(/^forbidden/);
    }
  });

  it('a missing document is not_found', async () => {
    const user = await createUser();
    const docId = await newId();
    expect(await rejection(createInvite(user, docId, 'a@example.com', 'viewer'))).toMatch(
      /^not_found/,
    );
    expect(await rejection(createLink(user, docId, 'viewer'))).toMatch(/^not_found/);
  });

  it('a bad role or email wins over the document', async () => {
    const user = await createUser();
    const docId = await newId();
    expect(await rejection(createInvite(user, docId, 'a@example.com', 'owner'))).toMatch(
      /^owner_rule/,
    );
    expect(await rejection(createInvite(user, docId, 'not-an-email', 'viewer'))).toMatch(
      /^invalid/,
    );
    expect(await rejection(createLink(user, docId, 'admin'))).toMatch(/^invalid/);
  });
});
