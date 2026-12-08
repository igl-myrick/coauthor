-- Taking a change_seq through the API (task 2.2).
--
-- PostgREST's sessions preload `safeupdate`, which rejects an UPDATE without a WHERE clause.
-- `_next_txn_seq` updated the one sync_clock row without one, so every write made through the
-- API (`apply_mutations`, and any RPC that changes synced rows) failed with "UPDATE requires
-- a WHERE clause". The tests connect as `postgres`, where safeupdate isn't loaded, so they
-- passed. The row is keyed by `id`, which is always true; matching on it changes nothing else.
-- `create or replace` keeps the function's owner and privileges.

create or replace function public._next_txn_seq()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  cached text := current_setting('coauthor.txn_seq', true);
  next_seq bigint;
begin
  if cached is null or cached = '' then
    update public.sync_clock set seq = seq + 1 where id returning seq into next_seq;
    perform set_config('coauthor.txn_seq', next_seq::text, true);  -- transaction-local
    return next_seq;
  end if;
  return cached::bigint;
end;
$$;
