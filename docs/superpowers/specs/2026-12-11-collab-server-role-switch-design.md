# The server's role through the shared pooler (stopgap)

**Status:** approved by the maintainer · 2026-12-11 · amends the server-core design (`2026-12-07-server-core-design.md`, "the server connects as `collab_server`") and follows from task 3.2's outcome (`2026-12-10-hosted-supabase-design.md`).

## Intent

On the hosted project, Supabase's shared pooler rejects every custom role's password, `collab_server` and throwaway test roles alike, while `postgres` connects (3.2 outcome). So the hosted server logs in as `postgres`. This change makes the server's queries run as `collab_server` anyway, so that **our own server code can't reach beyond `collab_server`'s three functions**, whichever role it logs in as.

It's a stopgap (maintainer, 2026-12-11). It doesn't protect against someone who takes over the server: Render holds the `postgres` password, and `postgres` can switch back. Only a connection that skips the shared pooler (Supabase Pro: the IPv4 add-on or the dedicated pooler) or a pooler fix closes that gap. A Supabase support ticket runs alongside this.

## Goals

- Every query the server sends for its work (the access check, the content fetch, the content store) runs as `collab_server`, locally and hosted.
- If the switch can't happen (the grant is missing, say), the server refuses to start, and the log says why.
- Locally nothing changes: the server still logs in as `collab_server`.

## Non-goals

- Making the shared pooler accept `collab_server`. That's Supabase's side.
- Protecting against a compromised server. See Intent.
- Changing what `collab_server` may do.

## Anti-goals

- A path where queries quietly run as `postgres`. A failed switch must fail the call, never fall through.
- Depending on undocumented pooler behavior. For example, whether the pooler passes a `role` startup parameter through.

## Constraints

- Through the session pooler, a pooled connection may be reused by any later call. So a role change must not outlive the call that made it.
- Postgres 17, locally and hosted, so the role grant's option syntax from Postgres 16 is available.
- Migrations need notice. The maintainer pushes them (`CLAUDE.md`).

## Approaches (maintainer picked 1)

|            | Approach                                                                                                                           | Trade-off                                                                                                                                                                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Chosen** | **1. Switch the role inside each call.** Each database call runs in a transaction that starts with `set local role collab_server`. | Works through any pooler, because the role ends with the transaction. Explicit in the code. Costs three extra round trips per call (`begin`, `set`, `commit`), and each call holds a pooled connection for all four statements. Calls come once per document opened and per debounced save, so this is negligible. |
|            | 2. Set the role at connection startup (a `role` startup parameter).                                                                | One option and no per-call cost, but it depends on the pooler passing the parameter through, which isn't documented. A silent drop would run everything as `postgres`.                                                                                                                                             |
|            | 3. A session-wide `set role` on each new pooled connection.                                                                        | postgres.js has no on-connect hook, so this means workarounds. Dropped.                                                                                                                                                                                                                                            |

## Design

**Migration** (this design is the notice `CLAUDE.md` requires): `supabase/migrations/<timestamp>_postgres_may_set_collab_server.sql`:

```sql
grant collab_server to postgres with inherit false, set true;
```

`postgres` may switch to `collab_server` but doesn't inherit its privileges. Since `collab_server` has fewer privileges, inheriting them would change nothing anyway; `inherit false` keeps the grant to its one purpose. Locally, the server logs in as `collab_server`, and a role may always switch to itself, so the grant changes nothing there.

**Server:** one helper, for example `asCollabServer(sql, (tx) => …)`. It opens a transaction, runs `set local role collab_server`, then runs the callback with the transaction. The three call sites in `server.ts` (`checkAccess`, `fetchState`, `storeState`) go through it. `access.ts` and `storage.ts` keep taking a query function, so they don't change.

**Startup check:** after the database check, `startServer` runs `select current_user` through the helper and requires `collab_server`. Otherwise it fails the same way the other startup checks do: the server doesn't listen, and the log names the cause without the connection string. On success it logs that the server's queries run as `collab_server`. The existing LISTEN/NOTIFY check doesn't change: LISTEN needs no privileges.

**Release order:** push the migration before advancing `production`. A server started without the grant fails its startup check, and Render keeps the previous deploy serving.

**Tests:**

- Local: the server keeps working as before (the existing suites).
- New: a client logged in as `postgres` (local admin), running through the helper:
  - `current_user` is `collab_server`;
  - selecting from `documents` is denied;
  - the three functions work;
  - after the call, the same connection is `postgres` again.
- New: the startup check fails before listening when the role switch is refused. For example, a test role with no grant.

**Docs:**

- The server-core design gains a line pointing here.
- The slice plan's §6 item ("the server's own database login") is updated: queries run as `collab_server`, and the login is still `postgres` until the pooler or Pro.
- Render's `DATABASE_URL` stays as it is now (`postgres`).

## Left to the builder

- The helper's name and file, and exactly how the call sites pass it the client.
- How the startup check is ordered relative to the signing key check.
- The migration's timestamp.
