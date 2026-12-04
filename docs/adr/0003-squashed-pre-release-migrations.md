# Pre-release migrations squashed into one baseline

Before V1 shipped, the fourteen migrations in `supabase/migrations/` were replaced by an eight-file baseline (`20261205000100_foundation.sql` to `20261205000800_scheduled_jobs.sql`), one file per area: foundation, documents and access, document content, mutations, pull, sharing, account deletion, scheduled jobs. Earlier migrations were never edited, so every change to a function copied its whole body into a later file: 16 functions had been redefined at least once, `pull_changes` existed in four versions, and about a third of the migration SQL was superseded text. Finding the live version of a function meant scanning every later file, and a one-line change showed up in review as a whole new function. Squashing is cheap only before migrations reach a project that has to keep them, so it was done while the one remote project held disposable data.

The baseline changes nothing in the database. Every statement keeps its final text; only comments outside function bodies were rewritten, to describe what each object does rather than how it changed. A schema-only `pg_dump` of a database built from the old migrations and one built from the baseline are identical, as is the seed data (`cron.job`, `mutation_ops`, `sync_clock`, `sync_horizon`). The old files remain in git history.

The one remote project's migration history listed the old versions, so it is reset and rebuilt from the baseline as part of this change (maintainer decision, 2026-12-03: its data was disposable). Once V1 ships, migrations that have reached a remote project are never squashed or edited again.

From here on, a change that would copy a large function into a new migration should first move the part that changes into a small helper function, so the new migration replaces only the helper. `_require_user` is the model: every RPC calls it, and changing who may call them replaces one short function.

## Considered options

- **Keep the history, and only use small helpers from now on.** It avoided touching the remote, but left every existing copy in place, and the next two planned changes (one function for granting a role, one guard for loading a document) would each have rewritten several large functions again.
- **Keep the history, and generate a dump of current definitions for reviewers.** It treated the symptom: the copies would have kept growing.
- **Rewrite the history but keep the remote's data,** by marking the old versions as reverted and the baseline as applied with `supabase migration repair`. Not needed, because the remote's data was disposable.
