-- The collaboration server's own database role (docs/superpowers/specs/2026-12-07-server-core-design.md).
--
-- RLS does not protect the Hocuspocus server path: the server connects with its own
-- credentials and checks access itself. So it gets the least it needs: one function that
-- returns the facts an admission decision is made from, and the two content functions.
-- No table privileges at all.
--
-- The role is created without login. Login and its password are set outside migrations:
-- locally by the server's test setup, and on the hosted project by the maintainer, so no
-- password is ever committed.

do $$
begin
  if not exists (select from pg_roles where rolname = 'collab_server') then
    create role collab_server nologin noinherit;
  end if;
end
$$;

-- The facts the server decides admission from (spec §7.2). Role logic stays in
-- effective_role; this function only gathers. Always returns exactly one row.
create function public.collab_access(p_user uuid, p_document_id uuid)
returns table (
  profile_live    boolean,
  document_exists boolean,
  deleted_at      timestamptz,
  purged_at       timestamptz,
  role            text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    exists (
      select from public.profiles p where p.id = p_user and p.deleted_at is null
    ),
    d.id is not null,
    d.deleted_at,
    d.purged_at,
    public.effective_role(p_user, 'document', p_document_id)
  from (select 1) as one
  left join public.documents d on d.id = p_document_id;
$$;

revoke execute on function public.collab_access(uuid, uuid) from public, anon, authenticated;

grant usage on schema public to collab_server;
grant execute on function
  public.collab_access(uuid, uuid),
  public.fetch_document_content(uuid, text),
  public.store_document_content(uuid, text, bytea)
to collab_server;
