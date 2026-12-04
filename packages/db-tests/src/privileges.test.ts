// Privileges audit (Review Focus 2): fails on any grant outside the allowlists, so a
// table or function reachable through the Data API by mistake is caught here.
import { describe, expect, it } from 'vitest';
import { sql } from './harness';

const RPCS = [
  'apply_mutations',
  'pull_changes',
  'search_profiles',
  'create_invite',
  'revoke_invite',
  'list_invites',
  'accept_pending_invites',
  'create_share_link',
  'revoke_share_link',
  'list_share_links',
  'redeem_share_link',
  'authorize_copy',
  'account_deletion_preview',
];
const RLS_HELPERS = ['can_view_document', 'can_see_profile', 'is_resource_owner'];
// Whole-table select. share_links is selectable column by column, without token_hash (R9).
const SELECTABLE = ['profiles', 'documents', 'access_grants', 'document_user_state', 'invites'];
const SHARE_LINK_COLUMNS = [
  'id',
  'resource_type',
  'resource_id',
  'role',
  'created_by',
  'created_at',
  'expires_at',
  'revoked_at',
];
const TABLE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
];

type FnRow = { proname: string; auth_exec: boolean; anon_exec: boolean };

async function functionsIn(schema: string): Promise<FnRow[]> {
  return sql<FnRow[]>`
    select p.proname,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_exec,
           has_function_privilege('anon', p.oid, 'execute') as anon_exec
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = ${schema}`;
}

async function publicTables(): Promise<string[]> {
  const rows = await sql<{ relname: string }[]>`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')`;
  return rows.map((r) => r.relname);
}

describe('privileges audit', () => {
  it('authenticated may execute exactly the public RPCs, anon none', async () => {
    const rows = await functionsIn('public');
    expect(rows.length).toBeGreaterThan(RPCS.length);
    for (const r of rows) {
      expect.soft(r.anon_exec, `anon can execute ${r.proname}`).toBe(false);
      expect
        .soft(r.auth_exec, `authenticated execute on ${r.proname}`)
        .toBe(RPCS.includes(r.proname));
    }
    for (const rpc of RPCS) expect(rows.map((r) => r.proname)).toContain(rpc);
  });

  it('in schema private, authenticated may execute exactly the RLS helpers, anon none', async () => {
    const rows = await functionsIn('private');
    expect(rows.map((r) => r.proname).sort()).toEqual([...RLS_HELPERS].sort());
    for (const r of rows) {
      expect.soft(r.anon_exec, `anon can execute private.${r.proname}`).toBe(false);
      expect.soft(r.auth_exec, `authenticated execute on private.${r.proname}`).toBe(true);
    }
    const [usage] = await sql<{ auth: boolean; anon: boolean }[]>`
      select has_schema_privilege('authenticated', 'private', 'usage') as auth,
             has_schema_privilege('anon', 'private', 'usage') as anon`;
    expect(usage).toEqual({ auth: true, anon: false });
  });

  it('in schema private, neither authenticated nor anon may read any table or view', async () => {
    // The access rule's views (ADR 0002) are read only by security definer functions.
    const rows = await sql<{ relname: string; auth: boolean; anon: boolean }[]>`
      select c.relname,
             has_table_privilege('authenticated', c.oid, 'select') as auth,
             has_table_privilege('anon', c.oid, 'select') as anon
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'private' and c.relkind in ('r', 'p', 'v', 'm')`;
    expect(rows.map((r) => r.relname).sort()).toEqual(['access', 'profile_visibility']);
    for (const r of rows) {
      expect.soft(r.auth, `authenticated select on private.${r.relname}`).toBe(false);
      expect.soft(r.anon, `anon select on private.${r.relname}`).toBe(false);
    }
  });

  it('anon may execute no function created by postgres in any non-system schema', async () => {
    // Catches a regression of the global default revoke (R3). Extension members are
    // excluded: citext's functions must stay callable for the type to work.
    const rows = await sql<{ fn: string }[]>`
      select n.nspname || '.' || p.proname as fn
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.proowner = 'postgres'::regrole
        and n.nspname not in ('pg_catalog', 'information_schema')
        and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
        and has_function_privilege('anon', p.oid, 'execute')`;
    expect(rows.map((r) => r.fn)).toEqual([]);
  });

  it('every public table has RLS enabled', async () => {
    const rows = await sql<{ relname: string }[]>`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity`;
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it('authenticated has select only on the allowed tables and no insert/update/delete anywhere', async () => {
    const tables = await publicTables();
    for (const t of [...SELECTABLE, 'share_links']) expect(tables).toContain(t);
    for (const table of tables) {
      for (const privilege of TABLE_PRIVILEGES) {
        const [r] = await sql<{ ok: boolean }[]>`
          select has_table_privilege('authenticated', ${'public.' + table}, ${privilege}) as ok`;
        const expected = privilege === 'SELECT' && SELECTABLE.includes(table);
        expect.soft(r!.ok, `authenticated ${privilege} on ${table}`).toBe(expected);
      }
    }
    const columns = await sql<{ attname: string; ok: boolean }[]>`
      select a.attname, has_column_privilege('authenticated', a.attrelid, a.attnum, 'select') as ok
      from pg_attribute a
      where a.attrelid = 'public.share_links'::regclass and a.attnum > 0 and not a.attisdropped`;
    for (const c of columns) {
      expect
        .soft(c.ok, `authenticated select on share_links.${c.attname}`)
        .toBe(SHARE_LINK_COLUMNS.includes(c.attname));
    }
    expect(columns.find((c) => c.attname === 'token_hash')?.ok).toBe(false);
  });

  it('anon has no privileges on any public table', async () => {
    for (const table of await publicTables()) {
      for (const privilege of TABLE_PRIVILEGES) {
        const [r] = await sql<{ ok: boolean }[]>`
          select has_table_privilege('anon', ${'public.' + table}, ${privilege}) as ok`;
        expect.soft(r!.ok, `anon ${privilege} on ${table}`).toBe(false);
      }
      const [col] = await sql<{ any: boolean }[]>`
        select coalesce(bool_or(has_column_privilege('anon', a.attrelid, a.attnum, 'select')), false) as any
        from pg_attribute a
        where a.attrelid = ${'public.' + table}::regclass and a.attnum > 0 and not a.attisdropped`;
      expect.soft(col!.any, `anon column select on ${table}`).toBe(false);
    }
  });
});
