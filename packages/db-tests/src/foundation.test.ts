import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { uuidv7 } from '@coauthor/shared';
import { asUser, createUser, newId, sql } from './harness';
import { withSessions } from './sessions';

// Fixed emails get a per-run suffix so the suite can rerun without a database reset.
const run = randomBytes(4).toString('hex');

describe('uuidv7', () => {
  it('generates version-7 ids that pass the check and sort by time', async () => {
    const a = await newId();
    await new Promise((r) => setTimeout(r, 2)); // same-millisecond ids compare at random (R7)
    const b = await newId();
    expect(a[14]).toBe('7');
    const [row] =
      await sql`select public._is_uuidv7(${a}::uuid) as ok, ${a}::uuid < ${b}::uuid as ordered`;
    expect(row).toEqual({ ok: true, ordered: true });
    const [v4] = await sql`select public._is_uuidv7(gen_random_uuid()) as ok`;
    expect(v4!.ok).toBe(false);
  });

  it('accepts client-generated ids', async () => {
    const [valid] = await sql`select public._is_uuidv7(${uuidv7()}::uuid) as ok`;
    expect(valid!.ok).toBe(true);
    const id = uuidv7(1_733_270_400_123);
    // Postgres 17's uuid_extract_timestamp reads only version 1, so decode the 48-bit prefix.
    const [time] = await sql`
      select ('x' || lpad(left(replace(${id}::uuid::text, '-', ''), 12), 16, '0'))::bit(64)::bigint as ms`;
    expect(Number(time!.ms)).toBe(1_733_270_400_123);
  });
});

describe('profiles', () => {
  it('creates a profile from OAuth metadata when an auth user is inserted', async () => {
    const id = await createUser({
      email: `ada-${run}@example.com`,
      name: 'Ada',
      avatarUrl: 'https://a.example/x.png',
    });
    const [p] =
      await sql`select display_name, avatar_url, email, change_seq from public.profiles where id = ${id}`;
    expect(p).toMatchObject({
      display_name: 'Ada',
      avatar_url: 'https://a.example/x.png',
      email: `ada-${run}@example.com`,
    });
    expect(p!.change_seq).not.toBeNull();
  });

  it('allows two users with the same email', async () => {
    // auth.users is unique on email only where is_sso_user = false (R6)
    await createUser({ email: `same-${run}@example.com` });
    await expect(
      createUser({ email: `same-${run}@example.com`, confirmed: false, ssoUser: true }),
    ).resolves.toBeTruthy();
  });

  it('creates the profile when GoTrue (supabase_auth_admin) inserts the user', async () => {
    // the deferred stamp fires at commit as supabase_auth_admin (R1)
    const id = await createUser({ asAuthAdmin: true });
    const [p] = await sql`select change_seq from public.profiles where id = ${id}`;
    expect(p!.change_seq).not.toBeNull();
  });

  it('refreshes display_name and avatar_url when auth metadata changes, with a higher change_seq', async () => {
    const id = await createUser({ name: 'Old', avatarUrl: 'https://a.example/old.png' });
    const [before] = await sql<
      { change_seq: string }[]
    >`select change_seq from public.profiles where id = ${id}`;
    await sql`update auth.users set raw_user_meta_data = '{"full_name":"New","avatar_url":"https://a.example/new.png"}' where id = ${id}`;
    const [after] = await sql<
      { display_name: string; avatar_url: string; change_seq: string }[]
    >`select display_name, avatar_url, change_seq from public.profiles where id = ${id}`;
    expect(after!.display_name).toBe('New');
    expect(after!.avatar_url).toBe('https://a.example/new.png');
    expect(BigInt(after!.change_seq)).toBeGreaterThan(BigInt(before!.change_seq));
  });

  it('falls back to the email local part when OAuth gives no name', async () => {
    const id = await createUser({ email: `grace-${run}@example.com`, name: '' });
    const [p] = await sql`select display_name from public.profiles where id = ${id}`;
    expect(p!.display_name).toBe(`grace-${run}`);
  });
});

describe('sync clock', () => {
  it('stamps change_seq in commit order, not write order', async () => {
    const [u1, u2] = [await createUser(), await createUser()];
    await withSessions(2, async ([a, b]) => {
      await a!.begin();
      await b!.begin();
      await a!.sql`update public.profiles set display_name = 'A' where id = ${u1}`; // A writes first
      await b!.sql`update public.profiles set display_name = 'B' where id = ${u2}`;
      await b!.commit(); // B commits first
      await a!.commit();
    });
    const rows = await sql<
      { id: string; change_seq: string }[]
    >`select id, change_seq from public.profiles where id in (${u1}, ${u2})`;
    const seq = Object.fromEntries(rows.map((r) => [r.id, BigInt(r.change_seq)]));
    expect(seq[u2]!).toBeLessThan(seq[u1]!);
  });

  it('gives every row written in one transaction the same change_seq', async () => {
    const [u1, u2] = [await createUser(), await createUser()];
    await sql.begin((tx) => [
      tx`update public.profiles set display_name = 'X' where id = ${u1}`,
      tx`update public.profiles set display_name = 'Y' where id = ${u2}`,
    ]);
    const rows =
      await sql`select distinct change_seq from public.profiles where id in (${u1}, ${u2})`;
    expect(rows).toHaveLength(1);
  });

  it('denies authenticated users access to sync_clock', async () => {
    const id = await createUser();
    await expect(asUser(id, (tx) => tx`select * from public.sync_clock`)).rejects.toThrow(
      /permission denied/,
    );
  });
});
