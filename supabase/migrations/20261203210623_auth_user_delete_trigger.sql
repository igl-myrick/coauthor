-- Runs the account cleanup whenever an Auth user is deleted (spec §7.2).
--
-- This trigger is why a deletion from the Supabase dashboard, or from GoTrue's admin API,
-- gets the same checks as the app's own flow: delete_account_data refuses while the user
-- owns a shared document (the whole delete then rolls back), and otherwise purges, revokes
-- and tombstones the profile in the same transaction as the Auth row's deletion.
--
-- It fires only on a hard delete. GoTrue's soft delete (the admin API's
-- should_soft_delete: true) updates the auth.users row instead of deleting it, so this
-- trigger does not run and no cleanup happens: the deletion endpoint must hard-delete
-- (spec §7.2).
--
-- Security definer because supabase_auth_admin, which GoTrue deletes as, has no execute
-- right on delete_account_data. A trigger function needs no execute right to fire, so no
-- role is granted one: the revoke below leaves only its owner able to call it directly
-- (Supabase's default privileges would otherwise give service_role execute).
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

revoke execute on function public._on_auth_user_delete()
  from public, anon, authenticated, service_role;

create trigger account_cleanup_on_delete
  before delete on auth.users
  for each row execute function public._on_auth_user_delete();
