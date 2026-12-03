-- Server-side Yjs state for each document's content and comments docs, written and read
-- only by the Hocuspocus server (spec §4.3 "Last edited", §4.6, §7.2).

create table public.document_content (
  document_id uuid not null references public.documents (id),
  kind        text not null check (kind in ('content', 'comments')),
  state       bytea not null,                      -- Y.encodeStateAsUpdate
  updated_at  timestamptz not null default now(),
  primary key (document_id, kind)
);

alter table public.document_content enable row level security;  -- no policies: server only
revoke all on public.document_content from anon, authenticated;

-- Marks the document as last edited now, at most once per 15 minutes, and only while it
-- is live. Content changes otherwise never touch the metadata row. Does not bump
-- version (that is for metadata conflicts) and does not notify access_changed; the
-- stamp trigger gives it a change_seq so clients pull it.
create function public.touch_content_edited(p_document_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.documents
  set content_edited_at = now()
  where id = p_document_id
    and deleted_at is null and purged_at is null
    and (content_edited_at is null or content_edited_at < now() - interval '15 minutes');
$$;

-- Saves the merged state, in one statement that writes only while the document is live,
-- so a late debounced store after trash or purge writes nothing and purge cannot be
-- undone. `for share` makes a concurrent trash or purge wait, or be seen, rather than
-- race. Returns true if it wrote. A content (not comments) store also updates
-- last edited.
create function public.store_document_content(p_document_id uuid, p_kind text, p_state bytea)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  written int;
begin
  insert into public.document_content (document_id, kind, state)
  select p_document_id, p_kind, p_state
  where exists (
    select 1 from public.documents
    where id = p_document_id and deleted_at is null and purged_at is null
    for share
  )
  on conflict (document_id, kind) do update
    set state = excluded.state, updated_at = now();
  get diagnostics written = row_count;
  if written > 0 and p_kind = 'content' then
    perform public.touch_content_edited(p_document_id);
  end if;
  return written > 0;
end;
$$;

-- The stored state for a live or trashed document (the owner reads Trash read-only);
-- null for a purged or missing one.
create function public.fetch_document_content(p_document_id uuid, p_kind text)
returns bytea
language sql
stable
security definer
set search_path = ''
as $$
  select c.state
  from public.document_content c
  join public.documents d on d.id = c.document_id
  where c.document_id = p_document_id and c.kind = p_kind and d.purged_at is null;
$$;

revoke execute on function public.touch_content_edited(uuid),
  public.store_document_content(uuid, text, bytea),
  public.fetch_document_content(uuid, text)
  from public, anon, authenticated;
grant execute on function public.touch_content_edited(uuid),
  public.store_document_content(uuid, text, bytea),
  public.fetch_document_content(uuid, text)
  to service_role;
