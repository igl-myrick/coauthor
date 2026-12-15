// The shared wire format (packages/shared) states each synced table's row keys. Pull sends
// rows as to_jsonb of the Postgres row, so a column added in a migration shows up here
// first: this test fails until the row type and its key list in packages/shared match.
import {
  ACCESS_GRANT_ROW_KEYS,
  DOCUMENT_ROW_KEYS,
  DOCUMENT_USER_STATE_ROW_KEYS,
  INVITE_ROW_KEYS,
  type InviteRow,
  PROFILE_ROW_KEYS,
  SHARE_LINK_ROW_KEYS,
  type ShareLinkRow,
} from '@coauthor/shared';
import { describe, expect, it } from 'vitest';
import { asUser, createUser, seedDocument, seedGrant, sql, uniqueEmail } from './harness';
import { pullAllAs } from './mutations';
import { createInvite, createLink } from './rpcs';

const sortedKeys = (row: object | undefined) => Object.keys(row ?? {}).sort();

describe('wire format', () => {
  it("each pulled row's keys are exactly its shared row type's keys", async () => {
    const [owner, friend] = [await createUser(), await createUser()];
    const { docId } = await seedDocument(owner);
    await seedGrant(docId, friend, 'editor');
    await sql`
      insert into public.document_user_state (user_id, document_id, starred)
      values (${owner}, ${docId}, true)`;

    const page = await pullAllAs(owner, 0);
    expect(page.documents).not.toHaveLength(0);
    expect(page.grants).not.toHaveLength(0);
    expect(page.user_state).not.toHaveLength(0);
    expect(page.profiles).not.toHaveLength(0);

    expect(sortedKeys(page.documents[0])).toEqual([...DOCUMENT_ROW_KEYS].sort());
    expect(sortedKeys(page.grants[0])).toEqual([...ACCESS_GRANT_ROW_KEYS].sort());
    expect(sortedKeys(page.user_state[0])).toEqual([...DOCUMENT_USER_STATE_ROW_KEYS].sort());
    expect(sortedKeys(page.profiles[0])).toEqual([...PROFILE_ROW_KEYS].sort());
  });

  it('invite payloads match their shared types', async () => {
    const owner = await createUser();
    const email = uniqueEmail('has-account');
    await createUser({ email });
    const { docId } = await seedDocument(owner);

    const invited = await createInvite(owner, docId, uniqueEmail('no-account'), 'viewer');
    const granted = await createInvite(owner, docId, email, 'viewer');
    const rows = await asUser(
      owner,
      (tx) => tx<{ i: InviteRow }[]>`select public.list_invites(${docId}) as i`,
    );

    expect(sortedKeys(invited)).toEqual(['invite_id', 'kind']);
    expect(sortedKeys(granted)).toEqual(['grant_id', 'kind']);
    expect(rows).toHaveLength(1);
    expect(sortedKeys(rows[0]?.i)).toEqual([...INVITE_ROW_KEYS].sort());
  });

  it('share links match their shared type', async () => {
    const owner = await createUser();
    const { docId } = await seedDocument(owner);
    await createLink(owner, docId, 'viewer');

    const rows = await asUser(
      owner,
      (tx) => tx<{ l: ShareLinkRow }[]>`select public.list_share_links(${docId}) as l`,
    );

    expect(rows).toHaveLength(1);
    expect(sortedKeys(rows[0]?.l)).toEqual([...SHARE_LINK_ROW_KEYS].sort());
  });
});
