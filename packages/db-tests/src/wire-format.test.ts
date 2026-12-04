// The shared wire format (packages/shared) states each synced table's row keys. Pull sends
// rows as to_jsonb of the Postgres row, so a column added in a migration shows up here
// first: this test fails until the row type and its key list in packages/shared match.
import {
  ACCESS_GRANT_ROW_KEYS,
  DOCUMENT_ROW_KEYS,
  DOCUMENT_USER_STATE_ROW_KEYS,
  PROFILE_ROW_KEYS,
} from '@coauthor/shared';
import { describe, expect, it } from 'vitest';
import { createUser, seedDocument, seedGrant, sql } from './harness';
import { pullAllAs } from './mutations';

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
});
