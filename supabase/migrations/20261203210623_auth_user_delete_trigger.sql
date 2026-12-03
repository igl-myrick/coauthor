-- Runs the account cleanup whenever an Auth user is deleted (spec §7.2).
--
-- This trigger is why a deletion from the Supabase dashboard, or from GoTrue's admin API,
-- gets the same checks as the app's own flow: delete_account_data refuses while the user
-- owns a shared document (the whole delete then rolls back), and otherwise purges, revokes
-- and tombstones the profile in the same transaction as the Auth row's deletion.
--
-- Security definer because supabase_auth_admin, which GoTrue deletes as, has no execute
-- right on delete_account_data. Like the other trigger functions, no client role may call
-- this one directly: the default privileges already withhold execute from public.
create function public._on_auth_user_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.delete_account_data(old.id);
  return old;
end;
$$;

create trigger account_cleanup_on_delete
  before delete on auth.users
  for each row execute function public._on_auth_user_delete();
