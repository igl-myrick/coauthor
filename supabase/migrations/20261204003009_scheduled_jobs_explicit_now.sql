-- Scheduled jobs take their clock, retention and scope as arguments (spec §6.5, §6.6).
--
-- The jobs used to read now() and act on every row in the database, so a test could only
-- backdate rows and assert "at least n". Now pg_cron passes now() and the retention
-- periods, and a caller can limit a run to some documents and users. Behaviour under
-- pg_cron is unchanged. Earlier migrations are never edited; the functions they created
-- are replaced here.

drop function public.purge_expired_trash();
drop function public.cleanup_tombstones(interval);

-- Purges every document trashed before p_now - p_retention. With p_document_ids, only
-- those documents are considered. Returns how many it purged.
create function public.purge_expired_trash(
  p_now timestamptz,
  p_retention interval,
  p_document_ids uuid[] default null
)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_count int := 0;
begin
  if p_now is null or p_retention is null then
    raise exception 'invalid: p_now and p_retention are required';
  end if;
  for v_id in
    select id from public.documents
    where deleted_at < p_now - p_retention and purged_at is null
      and (p_document_ids is null or id = any (p_document_ids))
    for update
  loop
    perform public.purge_document(v_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Hard-deletes tombstones from before p_now - p_retention: revoked grants, purged
-- documents (with any grants, invites and share links left on them), and
-- applied_mutations rows. With p_document_ids, only grants, invites, share links and
-- documents on those documents are considered; with p_user_ids, only those users'
-- applied_mutations. Then raises sync_horizon to the highest change_seq among the deleted
-- grants and documents (never lowering it), in the same transaction, so a client whose
-- cursor is older does a full pull instead of missing a deletion.
--
-- Returns what it deleted, and the sync horizon after the run.
create function public.cleanup_tombstones(
  p_now timestamptz,
  p_retention interval,
  p_document_ids uuid[] default null,
  p_user_ids uuid[] default null
)
returns table (grants int, documents int, applied_mutations int, horizon bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutoff timestamptz := p_now - p_retention;
  v_grants_max bigint;
  v_documents_max bigint;
begin
  if p_now is null or p_retention is null then
    raise exception 'invalid: p_now and p_retention are required';
  end if;

  with expired as (
    select id from public.documents
    where purged_at < v_cutoff and (p_document_ids is null or id = any (p_document_ids))
  ),
  deleted as (
    delete from public.access_grants g
    where (g.revoked_at < v_cutoff
           and (p_document_ids is null
                or (g.resource_type = 'document' and g.resource_id = any (p_document_ids))))
       or (g.resource_type = 'document' and g.resource_id in (select id from expired))
    returning g.change_seq
  )
  select count(*), max(change_seq) into grants, v_grants_max from deleted;

  delete from public.invites
  where resource_type = 'document'
    and resource_id in (
      select id from public.documents
      where purged_at < v_cutoff and (p_document_ids is null or id = any (p_document_ids)));
  delete from public.share_links
  where resource_type = 'document'
    and resource_id in (
      select id from public.documents
      where purged_at < v_cutoff and (p_document_ids is null or id = any (p_document_ids)));

  with deleted as (
    delete from public.documents
    where purged_at < v_cutoff and (p_document_ids is null or id = any (p_document_ids))
    returning change_seq
  )
  select count(*), max(change_seq) into documents, v_documents_max from deleted;

  with deleted as (
    delete from public.applied_mutations m
    where m.applied_at < v_cutoff and (p_user_ids is null or m.user_id = any (p_user_ids))
    returning 1
  )
  select count(*) into applied_mutations from deleted;

  update public.sync_horizon h
  set seq = greatest(h.seq, coalesce(v_grants_max, 0), coalesce(v_documents_max, 0))
  returning h.seq into horizon;

  return next;
end;
$$;

revoke execute on function
  public.purge_expired_trash(timestamptz, interval, uuid[]),
  public.cleanup_tombstones(timestamptz, interval, uuid[], uuid[])
  from public, anon, authenticated;

-- Daily, at quiet hours (UTC), with the retention periods of spec §6.5 and §6.6.
-- Scheduling by name replaces the existing job of that name.
select cron.schedule('coauthor-purge-expired-trash', '15 3 * * *',
  $cmd$select public.purge_expired_trash(now(), interval '30 days')$cmd$);
select cron.schedule('coauthor-cleanup-tombstones', '45 3 * * *',
  $cmd$select public.cleanup_tombstones(now(), interval '180 days')$cmd$);
