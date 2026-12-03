-- Scheduled jobs: purge documents left in Trash for 30 days, and hard-delete tombstones
-- past the 180-day sync horizon (spec §2 lifecycle, §6.5, §6.6).

-- Purges every document trashed more than 30 days ago. Returns how many it purged.
create function public.purge_expired_trash()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_count int := 0;
begin
  for v_id in
    select id from public.documents
    where deleted_at < now() - interval '30 days' and purged_at is null
    for update
  loop
    perform public.purge_document(v_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Hard-deletes tombstones older than p_retention: revoked grants, purged documents (with
-- any grants, invites and share links left on them), and applied_mutations rows. Then
-- raises sync_horizon to the highest change_seq among the deleted grants and documents
-- (never lowering it), so a client whose cursor is older does a full pull instead of
-- missing a deletion. Returns the number of rows deleted.
create function public.cleanup_tombstones(p_retention interval default interval '180 days')
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutoff timestamptz := now() - p_retention;
  v_grants int;
  v_grants_max bigint;
  v_documents int;
  v_documents_max bigint;
  v_mutations int;
begin
  with deleted as (
    delete from public.access_grants
    where revoked_at < v_cutoff
       or (resource_type = 'document'
           and resource_id in (select id from public.documents where purged_at < v_cutoff))
    returning change_seq
  )
  select count(*), max(change_seq) into v_grants, v_grants_max from deleted;

  delete from public.invites
  where resource_type = 'document'
    and resource_id in (select id from public.documents where purged_at < v_cutoff);
  delete from public.share_links
  where resource_type = 'document'
    and resource_id in (select id from public.documents where purged_at < v_cutoff);

  with deleted as (
    delete from public.documents where purged_at < v_cutoff
    returning change_seq
  )
  select count(*), max(change_seq) into v_documents, v_documents_max from deleted;

  with deleted as (
    delete from public.applied_mutations where applied_at < v_cutoff
    returning 1
  )
  select count(*) into v_mutations from deleted;

  update public.sync_horizon
  set seq = greatest(seq, coalesce(v_grants_max, 0), coalesce(v_documents_max, 0));

  return v_grants + v_documents + v_mutations;
end;
$$;

revoke execute on function public.purge_expired_trash(), public.cleanup_tombstones(interval)
  from public, anon, authenticated;

-- Daily, at quiet hours (UTC). Scheduling by name replaces an existing job of that name.
select cron.schedule('coauthor-purge-expired-trash', '15 3 * * *', 'select public.purge_expired_trash()');
select cron.schedule('coauthor-cleanup-tombstones', '45 3 * * *', 'select public.cleanup_tombstones()');
