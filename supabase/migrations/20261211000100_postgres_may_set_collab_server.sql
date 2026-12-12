-- postgres may switch to collab_server (docs/superpowers/specs/2026-12-11-collab-server-role-switch-design.md).
--
-- On the hosted project, Supabase's shared pooler rejects every custom role's password, so
-- the server logs in as postgres. It then runs each call as collab_server
-- (`set local role collab_server`), so its own code can't reach beyond collab_server's
-- three functions. A stopgap: whoever holds postgres's password can switch back.
--
-- `inherit false`: postgres gains only the right to switch, not collab_server's privileges.

grant collab_server to postgres with inherit false, set true;
