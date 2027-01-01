# Architecture spec: domain model and database (V1)

Status: draft for maintainer approval · 2026-12-01 · revised after plan review 2026-12-02 · account deletion added 2026-12-02

This spec defines coauthor's V1 domain model, the Postgres schema, the Dexie schema, the metadata sync protocol, and how Yjs content is stored and authorized. It is the reference agents build from, one component per task. It builds on `CLAUDE.md` and does not repeat its rules; where this spec is silent, `CLAUDE.md` governs. Terms are used as defined in `GLOSSARY.md`; single ownership is recorded in `docs/adr/0001-single-owner-as-access-grant.md`.

Decisions marked **(call)** were made by the spec author rather than the maintainer; flag any you want changed.

---

## 1. Intent

- **Main goal:** a plan solid enough that agents building individual components never have to invent schema, permissions, or sync behavior.
- **Also:** hold up under growth (more users, larger documents) and let V2 (projects, groups, team spaces) arrive without a painful migration.

### Goals

- Exact tables, columns, constraints, and Dexie stores for every V1 entity.
- One permission model (`access_grants` + one SQL helper) used by RLS, RPCs, and Hocuspocus.
- A correct, resumable metadata sync protocol (outbox push, `change_seq` pull, tombstones, access loss).
- Server-side Yjs storage and per-role authorization for content and comments.

### Non-goals (V1)

- Version history (but must not be blocked; see §9).
- Projects, groups, team spaces, folders, tags.
- Anonymous (signed-out) access via share links.
- Email delivery for invites (invites are matched by email at sign-in; how the invitee is told is out of scope).
- Data export. (Account deletion is in scope; see §2.)
- Notifications, mentions.
- "Edited by {name}" attribution. Lists show when a document was last edited (§4.3), not who edited it.
- Accepting an ownership transfer. Transfer takes effect immediately (§6.2).

### Anti-goals (a failure even if it works)

- Permission rules written in more than one place that can drift.
- Any path where a commenter or viewer can change document content.
- A pull that can silently skip a change.
- A trash that loses a collaborator's unsynced edits when the owner restores.
- Treating "Allow copies" as real protection in UI copy or docs.

---

## 2. Domain model

| Entity                      | What it is                                                                                                      | Owner on client   | Synced how    |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------- | ------------- |
| **Profile**                 | A user's display identity (name, avatar, email), created from OAuth sign-up; a tombstone after account deletion | Dexie (read-only) | Pulled        |
| **Document**                | A metadata row: title, flags, trash state. Content lives in Yjs.                                                | Dexie             | Outbox + pull |
| **Document content**        | The rich-text body, a Yjs doc named `doc:{id}`                                                                  | `Y.Doc`           | Hocuspocus    |
| **Document comments**       | Comment threads, a second Yjs doc named `doc:{id}:comments`                                                     | `Y.Doc`           | Hocuspocus    |
| **Access grant**            | A user's role on a resource                                                                                     | Dexie             | Outbox + pull |
| **Personal document state** | One user's starred / archived / last-opened for one document                                                    | Dexie             | Outbox + pull |
| **Invite**                  | A pending grant for an email address with no matching user yet                                                  | TanStack Query    | Online RPC    |
| **Share link**              | A revocable token granting a role to any signed-in user who opens it                                            | TanStack Query    | Online RPC    |

### Roles and capabilities

Roles are ranked `viewer < commenter < editor < owner`. Every non-purged document has **exactly one owner**, held as its single live owner access grant (never a column; see ADR 0001). Everyone else with a live grant is a collaborator with one of the other three roles. ("Collaborator" in this spec means any user with a live grant, the owner included.)

| Capability                                        | viewer | commenter | editor | owner                    |
| ------------------------------------------------- | ------ | --------- | ------ | ------------------------ |
| Open document, read content and comments          | ✓      | ✓         | ✓      | ✓                        |
| Write comments (`doc:{id}:comments`)              |        | ✓         | ✓      | ✓                        |
| Write content (`doc:{id}`), rename                |        |           | ✓      | ✓                        |
| Leave (remove own access)                         | ✓      | ✓         | ✓      | only by transferring     |
| Make a copy (when `allow_copies`)                 | ✓      | ✓         | ✓      | ✓                        |
| Make a copy (when not `allow_copies`)             |        |           |        | ✓                        |
| Share: grants, invites, share links, change roles |        |           |        | ✓ (never the owner role) |
| Transfer ownership to an existing collaborator    |        |           |        | ✓                        |
| Toggle `allow_copies`                             |        |           |        | ✓                        |
| Trash, restore, delete forever                    |        |           |        | ✓                        |
| See document in Trash; read it there (read-only)  |        |           |        | ✓                        |

Editors cannot share (maintainer decision, 2026-12-02). With one owner this makes the owner a bottleneck for sharing, trash, and `allow_copies`; revisit if that hurts in practice.

### Document lifecycle

```
           create                trash (owner)            purge (owner "Delete forever",
  (none) ─────────► live ─────────────────────► trashed ──  or 30 days after trash) ──► purged
                     │ ▲                          │                                      ▲
                     │ └────── restore (owner) ───┘                                      │
                     └──────────── purge (the owner's account deletion, unshared only) ──┘
```

- **live:** normal.
- **trashed:** `deleted_at` set. Hidden from every list except the owner's Trash. Only the owner can open it, and only read-only (content and comments), so they can find or copy a snippet without restoring it; Hocuspocus refuses everyone else and drops their connections. In Trash, text can be selected and copied to the clipboard, but "Make a copy" is unavailable, and opening the document does not update Recent (`last_opened_at`). Grants and personal state are kept. Collaborators' devices keep local content (so unsynced edits made before they learned of the trash survive a restore). In the UI a user who had it open sees "Moved to trash by {name}".
- **restored:** `deleted_at` cleared; everything resumes, and any unsynced local edits sync.
- **purged:** irreversible. Content rows deleted, grants revoked, personal state deleted, metadata reduced to a tombstone (`purged_at`). Every device that sees the tombstone calls `clearPersistence` for both Yjs docs and removes metadata. Unsynced edits are discarded.

**Revoking a user's access** is the deliberate way to cut someone off: the server rejects their connections (so offline edits never land) and their device clears metadata and local content on its next pull.

**Leaving** is a user revoking their own grant. It behaves exactly like revocation for that user: the document disappears from their lists, local metadata and content are cleared immediately (not waiting for sync), and any unsynced edits are discarded. The UI confirms first, and warns if there are unsynced edits or a copy set aside from refused ones. The owner cannot leave or be revoked; they must transfer ownership first (after which they are an editor and may leave), or trash the document.

**Transferring ownership** makes an existing collaborator the owner and the previous owner an editor, in one step. It takes effect immediately; the new owner does not have to accept.

**Archiving** is personal: it hides a document from one user's All list and affects nobody else. It is independent of trash: an archived document that is trashed and restored is still archived. Only revocation, leaving, or purge clears it (with the rest of that user's personal state). Archive exists because the owner cannot leave, so without it an owner's only way to declutter would be trash, which purges after 30 days.

### Account deletion

A user can delete their account. It is immediate and irreversible; there is no grace period (maintainer decision, 2026-12-02).

- **Shared documents block it.** A document is **shared** when it is live and at least one principal other than the owner holds a live grant on it. While the user owns any shared document, account deletion is refused and the UI lists those documents. The way out is to transfer each one, or to revoke every collaborator (which makes it unshared). Pending invites and unredeemed share links do not make a document shared.
- **Unshared documents are purged.** Every other document the user owns, live or trashed, is purged (§6.6) as part of the deletion. A trashed document never blocks, even if it had collaborators: only the owner can see it, and they could already "Delete forever" it. Purge revokes its invites and share links.
- **Access to other people's documents ends.** Every grant the user holds on documents they don't own is revoked, as if they had left, and their personal state is deleted.
- **The profile becomes a tombstone.** Their profile row is kept forever with `deleted_at` set, the display name replaced by "Unknown user", and avatar and email cleared (§4.2). Grants they gave, invites they sent, and share links they created keep pointing at it. Their comments on other people's documents stay, shown as by "Unknown user" (§7.4). Their content edits stay part of those documents.
- **Copies** other users made of the user's documents are independent documents and are unaffected.
- **Atomic.** The check for shared documents and all of the above happen in the same transaction as the deletion of the Supabase Auth user (§7.2), so a document shared mid-deletion makes the deletion fail rather than slip through.
- **Online only**, like the RPCs in §8. It is not a metadata write and does not go through the outbox.

**Warnings before deleting.** The client first pushes the outbox. It then calls `account_deletion_preview()` (§8) and, if nothing blocks, shows what will be lost: every unshared document that will be purged (by title, trashed ones included), the pending invites and share links that will be revoked, any outbox entries still unsynced on this device, and that unsynced changes on the user's other devices will be lost too. The user confirms by typing a confirmation phrase **(call)**, then signs in again with their OAuth provider (maintainer decision, 2026-12-03). The app has no passwords, so a fresh sign-in is the prompt that proves the person at the keyboard controls the account; the server refuses a deletion without one (§7.2).

**The user's other devices** cannot tell a deleted account from an expired session, so they keep working offline as usual. When a device next tries to refresh its session or sign in and the account no longer exists (or its own profile arrives with `deleted_at` set), it shows "This account was deleted" and clears that user's local data as on sign-out (§5), without pushing or asking. Anything unsynced there is lost.

**After deletion,** an access token issued before the deletion stays valid until it expires. Every server path rejects a caller whose profile is a tombstone or missing (§4.2), so such a token can do nothing. Signing up again with the same OAuth account creates a new, unrelated user; pending invites addressed to their email still match it.

**Losing write access while offline.** If a user's role drops below what their unsynced local changes need (an editor becomes a viewer or commenter, or a commenter becomes a viewer), the server will never accept those changes. When the client connects read-only, its local state contains updates the server lacks, and the device has the lowered role, it sets those edits aside and resets the local content or comments to the server's state at once, without waiting for the user (maintainer, 2026-12-24; `docs/superpowers/specs/2026-12-24-refused-edits-design.md`):

- if `allow_copies` is on, a finished copy of the content is kept on the device, outside the document. The "Not saved" notice offers "Save as a new document" (the normal copy flow, §7.3, using that copy) and Discard;
- if `allow_copies` is off, no copy is kept: the notice says that the changes cannot be saved;
- refused comments are never kept: the notice says how many of the user's own were lost, if any.

If nothing visible was lost, such as a word typed and then undone, it resets without a notice.

Either way the local `Y.Doc` never keeps edits the server has refused, so they cannot land later if the user's role is raised again.

### Copies

- Any user may copy a document they can open, if `allow_copies` is true or they are the owner. Copying requires being online.
- `allow_copies` defaults to `true` **(call)**. Turning it off stops new copies only; existing copies are unaffected.
- A copy is a new, independent document owned by the copier: new UUIDv7, title `"Copy of {title}"`, no link back to the source, unaffected by anything that happens to the source.
- The copy's content is the source's _current_ content rebuilt into a fresh `Y.Doc` (ProseMirror JSON → new `Y.Doc` through the Tiptap schema), so the source's Yjs history (which can contain deleted text) is not carried over. Comments are not copied **(call)**.
- The UI and docs must not present `allow_copies` as protection: anyone who can read can select-and-copy or screenshot.

---

## 3. Approaches considered

### 3.1 Where outbox mutations are applied

|            | Approach                                                                         | Trade-off                                                                                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Chosen** | **Supabase RPC functions** (`apply_mutations`, `pull_changes`, plus online RPCs) | One transaction per batch; permission logic in SQL beside RLS that already reads `access_grants`; no extra hop; tested against local Supabase. Cost: logic in PL/pgSQL, which is harder to type-check. |
| Rejected   | Endpoint on `apps/server` (TypeScript)                                           | Shared TS types, but the server bypasses RLS, so permission rules would exist twice (SQL + TS) and could drift; metadata sync would depend on the collaboration server's uptime.                       |

### 3.2 How the server stores Yjs content

|            | Approach                                                               | Trade-off                                                                                                                                                     |
| ---------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chosen** | **One merged state per Yjs doc**, saved by Hocuspocus after a debounce | Simple and well understood; each save rewrites the full state, fine up to several MB. Version history can be added later as a separate table of saved states. |
| Rejected   | Append-only update log + compaction job                                | Cheaper writes for very large documents and a natural history base, but needs a compaction job and more edge cases for a scale problem V1 doesn't have.       |

---

## 4. Postgres schema

All objects live in `public` unless noted. All timestamps are `timestamptz`. All synced-entity IDs are client-generated UUIDv7, validated by a `CHECK` that the UUID version nibble is 7. Extensions: `citext`, `pg_cron`.

### 4.1 Sync clock

```sql
create table sync_clock (
  id   boolean primary key default true check (id),  -- single row
  seq  bigint  not null default 0
);
```

Every transaction that changes a synced row stamps it with a `change_seq` taken from this row via `update sync_clock set seq = seq + 1 returning seq`, **as the last step before commit**. The row lock serializes those commits, so commit order equals `change_seq` order and a pull can never skip a row committed later with a lower number.

Mechanics **(call)**: `change_seq` is nullable at the column level. Writing functions insert/update rows with `change_seq = null`, record the touched keys, and as their final statement call `_stamp`, which takes one clock value and assigns it to every touched row. A `deferrable initially deferred` constraint trigger on each synced table raises if a row reaches commit with `change_seq is null`. This keeps the clock lock held only for the stamping step, not the whole batch.

Why not a plain sequence: `nextval()` values become visible in commit order, not number order, so a reader can see 6 before 5 commits and advance its cursor past 5 for good. **(call)**

Scale note: this serializes metadata writes (not content writes, which go through Hocuspocus). Metadata write volume is low (renames, stars, batched last-opened). If it ever bottlenecks, the path forward is per-partition clocks or a WAL/LSN-based feed; the client protocol (opaque cursor) does not change.

All synced tables carry `change_seq bigint` (enforced non-null at commit, above) with an index. Where the DDL below shows `change_seq bigint not null`, read it as this deferred rule. Writes outside `apply_mutations` (the purge job, invite acceptance, share-link redemption) must also stamp from `sync_clock`. Put this in one internal function, `_stamp(table, keys)` or equivalent, and use it everywhere.

### 4.2 `profiles`

```sql
create table profiles (
  id            uuid primary key,           -- the auth.users id; no foreign key (see below)
  display_name  text not null,
  avatar_url    text,
  email         citext,                     -- null only on a tombstone
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,                -- set by account deletion (§2)
  change_seq    bigint not null,
  check (deleted_at is not null or email is not null)
);
create index on profiles (email);
```

- **Tombstones.** Account deletion (§2) turns the profile into a tombstone: `deleted_at = now()`, `display_name = 'Unknown user'`, `avatar_url` and `email` null, `change_seq` stamped. A tombstone is never hard-deleted (§6.5 does not touch profiles), so the columns that name a user (`documents.deleted_by`, `access_grants.granted_by`, `invites.invited_by` and `accepted_by`, `share_links.created_by`) never block a deletion and need no `on delete` rule. For the same reason `profiles.id` has no foreign key to `auth.users`: the Auth row is deleted, the profile row stays.
- **A tombstoned or missing profile is refused everywhere.** `apply_mutations`, `pull_changes`, every RPC in §8, and the Hocuspocus server's `onAuthenticate` reject a caller whose profile is missing or has `deleted_at` set (`forbidden`). This covers access tokens issued before the deletion. `search_profiles` never returns tombstones.

- **Unknown user.** The client shows any profile that is a tombstone, or that it does not have, as "Unknown user". It decides from `deleted_at` or absence, not from `display_name` (maintainer decision, 2026-12-03). A device can lack a profile for a harmless reason, such as one not pulled yet. It can also lack one because the grant rows that named a deleted user were hard-deleted after 180 days (§6.5), after which a full pull never sends their tombstone. Both cases look the same, so the server does not keep those grants.
- Created by a trigger on `auth.users` insert, from OAuth metadata. The ID comes from Supabase Auth (the one synced entity whose ID is not client-generated).
- Identity **(call)**: rely on Supabase's automatic identity linking (on by default), so signing in with Google and GitHub using the same verified email yields one user. `email` is **not** unique: Supabase links identities only on a verified email, so an unverified OAuth email matching an existing user produces a second `auth.users` row, and a unique index would make the profile trigger fail and block that sign-in. Invites match only a confirmed email (`auth.users.email_confirmed_at is not null`), and `search_profiles` (§8) must handle more than one exact email match.
- Read-only to clients in V1; refreshed from OAuth metadata on sign-in **(call)**.

### 4.3 `documents`

```sql
create table documents (
  id            uuid primary key,                 -- client UUIDv7
  title         text not null default '' check (char_length(title) <= 500),
  allow_copies  boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  content_edited_at timestamptz,                  -- last edited (throttled, see below)
  deleted_at    timestamptz,                      -- trashed
  deleted_by    uuid references profiles(id),
  purged_at     timestamptz,                      -- tombstone
  version       integer not null default 1,
  change_seq    bigint not null
);
create index on documents (deleted_at) where deleted_at is not null and purged_at is null;
```

- On purge: `title` set to `''`, `purged_at` set, everything else kept as a tombstone.
- No `owner_id` or `created_by` column: ownership is a grant (ADR 0001), and who created a document carries no rights. The initial owner grant's `granted_by` records the creator if it is ever needed.
- **Last edited (`content_edited_at`):** when the server last received a content change, accurate to about 15 minutes. Content changes never otherwise touch this row, so the Hocuspocus `store` hook (§7.2) calls an internal SQL function, `touch_content_edited(id)`, after a successful content store. It updates the row only if the document is live **and** `content_edited_at` is null or more than 15 minutes old, then stamps `change_seq` through `_stamp`. The throttle caps this at about 4 metadata writes per hour per actively edited document, which keeps it clear of the §4.1 clock bottleneck. It does **not** increment `version` (that column is for metadata conflicts) and does **not** fire `access_changed`. Edits made offline count from when they reach the server. The client may show its own unsynced local edit time for a document until that is superseded.

### 4.4 `access_grants`

```sql
create table access_grants (
  id              uuid primary key,               -- client UUIDv7 (or server-generated for invite/link grants)
  resource_type   text not null check (resource_type in ('document')),
  resource_id     uuid not null,
  principal_type  text not null check (principal_type in ('user')),
  principal_id    uuid not null,
  role            text not null check (role in ('viewer','commenter','editor','owner')),
  source_link_id  uuid references share_links(id),  -- set if created by redeeming a share link
  granted_by      uuid references profiles(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  revoked_at      timestamptz,                       -- soft delete
  version         integer not null default 1,
  change_seq      bigint not null,
  unique (resource_type, resource_id, principal_type, principal_id)
);
create index on access_grants (principal_type, principal_id, resource_type) where revoked_at is null;
create index on access_grants (resource_type, resource_id);
create unique index access_grants_one_owner
  on access_grants (resource_type, resource_id)
  where role = 'owner' and revoked_at is null;
```

- One row per (resource, principal). Revoking sets `revoked_at`; granting again clears it and sets the new role (the row is revived, not duplicated).
- `resource_id` is polymorphic and has no FK. A trigger checks that the referenced row exists for `resource_type = 'document'`.
- **Owner rule:** every non-purged document has exactly one live owner grant. At most one is enforced by the partial unique index `access_grants_one_owner`. At least one is enforced by a `deferrable initially deferred` constraint trigger checked at commit (so `document.create`, which inserts the document before its owner grant, passes). The trigger skips documents with `purged_at` set, and `purge_document` sets `purged_at` before revoking grants (§6.6). The owner grant can change only through `document.create` and `grant.transferOwnership`; any other mutation that would add, remove, revoke, or change an owner grant is rejected with `owner_rule`. Because the unique index cannot be deferred, a transfer demotes the old owner before promoting the new one.
- Share-link grants: revoking a share link revokes every grant with that `source_link_id` whose role has not since been changed by the owner **(call)**. The owner changing a link-sourced grant's role clears `source_link_id`, making it a direct grant.

### 4.5 `document_user_state`

```sql
create table document_user_state (
  user_id             uuid not null references profiles(id) on delete cascade,
  document_id         uuid not null references documents(id),
  starred             boolean not null default false,
  starred_changed_at  timestamptz,                -- client time of the last star/unstar
  archived            boolean not null default false,
  archived_changed_at timestamptz,
  last_opened_at      timestamptz,
  change_seq          bigint not null,
  primary key (user_id, document_id)
);
create index on document_user_state (user_id, change_seq);
```

- Natural composite key, so no generated ID **(call)**.
- Merge rules (applied by the server and mirrored by the client): `last_opened_at = greatest(old, new)`; `starred` / `archived` take the value whose `*_changed_at` is newer. A device returning online with old values can never overwrite newer ones.
- Only the owning user can read or write their rows.
- Deleted on purge and on access revocation.

### 4.6 `document_content` (server-only)

```sql
create table document_content (
  document_id  uuid not null references documents(id),
  kind         text not null check (kind in ('content','comments')),
  state        bytea not null,                    -- Y.encodeStateAsUpdate
  updated_at   timestamptz not null default now(),
  primary key (document_id, kind)
);
```

- No RLS policies grant client roles any access. Only the Hocuspocus server (privileged connection) reads and writes it.
- Rows are deleted on purge.

### 4.7 `invites` (online-only)

```sql
create table invites (
  id             uuid primary key default gen_random_uuid(),
  resource_type  text not null check (resource_type in ('document')),
  resource_id    uuid not null,
  email          citext not null,
  role           text not null check (role in ('viewer','commenter','editor')),  -- never owner
  invited_by     uuid not null references profiles(id),
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null default now() + interval '30 days',
  accepted_at    timestamptz,
  accepted_by    uuid references profiles(id),
  revoked_at     timestamptz,
  unique (resource_type, resource_id, email)
);
```

- Not synced; server-generated IDs are fine (not a synced entity).
- Inviting an email that already has a profile creates a grant directly instead of an invite.
- `accept_pending_invites()` runs on sign-in. It converts every live, unexpired invite matching the user's verified email into a grant.

### 4.8 `share_links` (online-only)

```sql
create table share_links (
  id             uuid primary key default gen_random_uuid(),
  resource_type  text not null check (resource_type in ('document')),
  resource_id    uuid not null,
  token_hash     bytea not null unique,           -- sha256 of a random 32-byte token; raw token shown once
  role           text not null check (role in ('viewer','commenter','editor')),  -- never owner
  created_by     uuid not null references profiles(id),
  created_at     timestamptz not null default now(),
  expires_at     timestamptz,
  revoked_at     timestamptz
);
```

- Redeeming requires a signed-in user and creates (or upgrades, never downgrades) a grant with `source_link_id`. It never changes a **direct** grant (a live grant without `source_link_id`): a user who already has one just opens the document, and the owner changes their role if needed (maintainer decision, 2026-12-02). So revoking a link never takes away access the owner gave directly. A grant from another link can still be raised, and is then sourced from this link.
- Links on trashed documents cannot be redeemed; purge revokes them.

### 4.9 `applied_mutations`

```sql
create table applied_mutations (
  mutation_id  uuid primary key,
  user_id      uuid not null,
  applied_at   timestamptz not null default now(),
  result       jsonb not null                      -- the per-mutation result returned to the client
);
```

- A replayed `mutation_id` returns the stored result without re-applying.
- Rows older than the sync horizon (§6.5) are pruned by `pg_cron`. A mutation replayed after its row is pruned must still be safe: in particular, a `document.create` whose `id` already exists with the caller's owner grant (`ownerGrantId`) returns `applied` with the current row instead of failing on the duplicate key.

### 4.10 Permission helper (single source of truth)

```sql
create function role_rank(role text) returns int ...;              -- viewer 1 … owner 4
create function effective_role(p_user uuid, p_resource_type text, p_resource_id uuid)
  returns text ...;                                                 -- null if no live grant
create function has_role(p_user uuid, p_resource_type text, p_resource_id uuid, p_min text)
  returns boolean ...;
```

- The rule itself lives in two views in schema `private` (ADR 0002). Clients cannot read them.
  - `private.access`: one row per **user with access** per resource, with their role. In V1, these are the user's own live grants. In V2 this is the one place that learns about group principals and project inheritance, and `effective_role` takes the highest role when a user reaches a resource more than one way.
  - `private.profile_visibility`: which profiles a viewer may see, and why (`via`):
    - `self`: their own profile;
    - `co_user`: users with access to a resource the viewer can access;
    - `named`: anyone a grant on such a resource names as its principal or `granted_by`, revoked grants included.
- `effective_role` reads `private.access`. RLS policies, every RPC, and the Hocuspocus server (over its Postgres connection) call these functions, and pull and the profile RLS policy read the views. **No other code computes a role or decides access.**
- Grant-holder questions (is a document shared, which grants are on it) stay plain reads of `access_grants`, because they ask who holds a grant, not who can access.
- The rule is held in views, not functions, so Postgres inlines them and a point lookup reaches the indexes (ADR 0002).
- Document state (trashed or purged) is checked separately by callers, because the owner can still see and read a trashed document in Trash.

### 4.11 RLS summary

| Table                                                 | select (authenticated)                                               | insert / update / delete |
| ----------------------------------------------------- | -------------------------------------------------------------------- | ------------------------ |
| `profiles`                                            | own row, or any profile in `private.profile_visibility` (§4.10)      | none                     |
| `documents`                                           | live grant on it                                                     | none (RPC only)          |
| `access_grants`                                       | own grants, or any grant on a document where caller has a live grant | none (RPC only)          |
| `document_user_state`                                 | own rows                                                             | none (RPC only)          |
| `invites`, `share_links`                              | owner of the resource                                                | none (RPC only)          |
| `document_content`, `applied_mutations`, `sync_clock` | none                                                                 | none                     |

Writing RPCs are `security definer` and check permissions explicitly with `has_role`, with `search_path` pinned.

---

## 5. Dexie schema (`packages/sync`)

```ts
db.version(1).stores({
  documents: 'id, changeSeq, contentEditedAt, deletedAt, purgedAt, syncState',
  accessGrants:
    '[resourceType+resourceId+principalType+principalId], id, [resourceType+resourceId], principalId, syncState',
  documentUserState: '[userId+documentId], userId, lastOpenedAt, syncState',
  profiles: 'id',
  outbox: 'mutationId, createdAt, [entity+entityId+op]',
  syncMeta: 'key', // { key: 'cursor', value }, { key: 'userId', value }
});
```

- Field names mirror Postgres in camelCase. Row types come from `packages/shared`.
- `starred` and `archived` are not indexed: IndexedDB cannot index booleans, so Starred and Archived filter one user's state rows in memory (maintainer, 2026-12-04; `docs/superpowers/specs/2026-12-04-local-database-design.md`).
- Every synced row also has client-only `syncState: 'synced' | 'pending' | 'conflict'`. `conflict` is used only for a document whose create the server rejected (maintainer, 2026-12-16; `docs/superpowers/specs/2026-12-16-rejected-changes-design.md`).
- `version(2)` adds `rejectedChanges: 'mutationId, documentId'`, local only: each change the server rejected, with its op, payload and reason, until the user dismisses it (same decision).
- `version(3)` adds `contentUploads: 'key'`, local only: for each content key, the last saved change the server has. Later ones are waiting to upload (maintainer, 2026-12-23; `docs/superpowers/specs/2026-12-23-background-upload-design.md`).
- `version(4)` adds `refusedEdits: 'id, documentId'`, local only: the edits the server refused after a role was lowered (§2), with a finished copy of the content when copying is allowed, until the user saves, discards or dismisses them. They go with their document (maintainer, 2026-12-24; `docs/superpowers/specs/2026-12-24-refused-edits-design.md`).
- `version(5)` adds `contentBases: 'key'`, local only: a document's content from when this device was last in step with the server, kept while edits wait, to find edits that overlap (maintainer, 2027-01-01; `docs/superpowers/specs/2027-01-01-overlapping-edits-design.md`). It goes with its document.
- Grants are keyed locally by (resource, principal), matching the server's unique key, because the server may keep a different `id` than the client generated (for example a revived row). The client always adopts the `id` the server returns **(call)**.
- The local DB is per signed-in user. Signing out first syncs and uploads for up to 10 seconds if online; if documents could still lose something, it names them and requires explicit confirmation before clearing the user's Dexie data, document content included. That covers waiting outbox entries, content and comments that may not have uploaded, rejected creates, copies set aside from refused edits, and edits refused during the sign-out that could not be kept (`docs/superpowers/specs/2026-12-28-sign-out-set-aside-design.md`); the clear checks the list again, against what the user was shown, and that the device still belongs to that user, in its own transaction. Signing in as someone else is refused while the previous user has such documents (`docs/superpowers/specs/2026-12-24-sign-out-unsynced-design.md`). Content is stored in the same Dexie database (ADR 0005), so `clearAllPersistence(db)` clears every document's content, not just that of document IDs still in Dexie's metadata. Waiting `userState.touch` entries don't count: clearing them loses only when a document was last opened (maintainer, 2026-12-15; `docs/superpowers/specs/2026-12-15-lists-design.md`).
- Views are local queries: **All** (live, not archived), **Recent** (by `lastOpenedAt`), **Starred**, **Archived**, and **Trash** (trashed and caller is owner). Lists can show and sort by last edited (`contentEditedAt`).

---

## 6. Metadata sync protocol

### 6.1 Outbox entry

```ts
type OutboxEntry = {
  mutationId: string; // UUIDv7
  op: MutationOp; // see 6.2
  entity: 'document' | 'grant' | 'userState';
  entityId: string;
  payload: unknown; // typed per op in packages/shared
  baseVersion: number | null;
  createdAt: string;
  attempts: number;
  lastError?: string;
};
```

Repository functions write the Dexie row and the outbox entry in one Dexie transaction (per `CLAUDE.md`).

**Coalescing:** a new `userState.touch` replaces any not-yet-sent `userState.touch` for the same document. A new `document.update` merges into a not-yet-sent `document.update` for the same document. Entries already in flight are never modified.

**One sync worker per origin.** Several tabs or windows can share one Dexie database. Only one of them runs the sync worker (push, pull, coalescing of in-flight state), chosen with the Web Locks API (`navigator.locks.request` on a fixed lock name, held for the worker's lifetime). The other tabs read Dexie through `useLiveQuery` and write through the repository functions as usual; when the lock holder closes, another tab acquires the lock and takes over. Web Locks is a built-in browser API and works in Electron's renderer, so this needs no dependency.

### 6.2 Mutation ops

| Op                        | Payload                                                                      | Who                                                             | Server effect                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `document.create`         | `{ id, title, allowCopies, ownerGrantId }`                                   | any user                                                        | Insert document and an owner grant for the caller (using `ownerGrantId`)                                                                                        |
| `document.update`         | `{ id, patch: { title?, allowCopies? } }`                                    | title: editor+; allowCopies: owner                              | Per-field last-write-wins                                                                                                                                       |
| `document.trash`          | `{ id }`                                                                     | owner                                                           | Set `deleted_at = now()`, `deleted_by`                                                                                                                          |
| `document.restore`        | `{ id }`                                                                     | owner                                                           | Clear `deleted_at`, `deleted_by`                                                                                                                                |
| `document.purge`          | `{ id }`                                                                     | owner, document must be trashed                                 | Purge (§6.6)                                                                                                                                                    |
| `grant.set`               | `{ id, resourceId, principalId, role }`                                      | owner; `role` is never `owner`, and the target is not the owner | Upsert by (resource, principal); revives a revoked row                                                                                                          |
| `grant.revoke`            | `{ resourceId, principalId }`                                                | owner; the target is not the owner                              | Set `revoked_at`; delete that user's personal state for the document                                                                                            |
| `grant.leave`             | `{ resourceId }`                                                             | self, any live role except owner                                | Set `revoked_at` on the caller's own grant; delete their personal state. Redeeming a share link later grants access again                                       |
| `grant.transferOwnership` | `{ resourceId, toPrincipalId }`                                              | owner; target has a live non-owner grant; document live         | In one transaction: demote the caller's grant to `editor`, then promote the target's grant to `owner` (clearing its `source_link_id`). Takes effect immediately |
| `userState.set`           | `{ documentId, starred?, starredChangedAt?, archived?, archivedChangedAt? }` | self, live grant                                                | Merge per §4.5                                                                                                                                                  |
| `userState.touch`         | `{ documentId, openedAt }`                                                   | self, live grant                                                | `last_opened_at = greatest(...)`                                                                                                                                |

Copying is a `document.create` preceded by the online RPC `authorize_copy(source_id)` (§7.3).

### 6.3 Push: `apply_mutations(batch jsonb) returns jsonb`

- **Wire format: snake_case** (maintainer decision, 2026-12-02). Everything the server sends or reads as an envelope uses snake_case, like every other Supabase response; rows are `to_jsonb` of their Postgres row, so their keys are the column names. Op payloads (§6.2) are the one exception: the client writes them, so they keep the camelCase keys in §6.2. `packages/sync` converts at this boundary, in one place, to the camelCase names used in Dexie (§5) and `packages/shared`.
- The batch is a JSON array of `{ mutation_id, op, payload, base_version }`; the result is an array, in the same order, of `{ mutation_id, status: 'applied' | 'rejected', reason?, row }`. At most 100 entries per batch.
- The client sends up to N pending entries in `createdAt` order (N = 50 **(call)**).
- The server processes them in order, in one transaction. A mutation that fails validation or permission does **not** abort the batch; it gets a `rejected` result. Each mutation's result (`applied` + the resulting row, or `rejected` + reason code) is stored in `applied_mutations`.
- **Conflicts:** `baseVersion` is compared with the row's `version`. A mismatch alone does not reject; fields are last-write-wins in server-apply order. This is intended for shared fields such as `title`: a device returning after a long time offline can overwrite a newer rename. Client clocks are not trusted for shared data, and renames are rare enough that this is accepted (maintainer decision, 2026-12-02). Personal state is different and merges by `*_changed_at` (§4.5). Mutations are **rejected** only for: no permission, document trashed (except `restore`/`purge`), document purged, owner-rule violation, or invalid payload.
- **Every result, applied or rejected, carries the current server row** (or `null` if the caller can no longer see it). This is how the client gets server truth for that row; it does not rely on a later pull, because the pull cursor may already be past that row's `change_seq`.
- **Client handling of results** **(call)**:
  - The outbox entry is removed on any result.
  - If no other pending entries exist for that row, the returned row replaces the local one (`syncState: 'synced'`, or removed if `null`).
  - If other entries are still pending, the returned row is kept as the row's server base, and the later entries' results will carry newer rows.
  - A rejected mutation is recorded in `rejectedChanges` (§5) with its reason until the user dismisses it, and its row takes the server's value like any other result; the UI never drops it silently. The few rejections that need no notice are listed in `docs/superpowers/specs/2026-12-16-rejected-changes-design.md` (maintainer, 2026-12-16; this replaces marking the row `conflict`). Later pending entries for the same row are still sent and get their own results.
  - A rejected `document.create` marks the document `syncState: 'conflict'`, keeps its local content and offers "Retry" or "Discard" (discard calls `clearPersistence`).
- `version` increments on every applied change to a row.
- Reason codes: `forbidden`, `not_found`, `trashed`, `purged`, `owner_rule`, `invalid`.
- When several apply, the first wins, in this order: `invalid` (the payload), `not_found` or `purged` (the document), `forbidden` (the caller's role), `trashed`, then the op's own rules. So a caller without access never learns that a document is trashed. A purged document is `purged` only to a user who ever held a grant on it; to anyone else it is `not_found`, like a missing one (maintainer decision, 2026-12-04). The §8 RPCs that take a document follow the same order.

### 6.4 Pull: `pull_changes(cursor bigint, limit int) returns jsonb`

Returns `{ documents, grants, user_state, profiles, removed, cursor, has_more }` or `{ reset_required: true }` (snake_case, §6.3). `limit` is capped at 1000. On the last page (`has_more` false) `cursor` is at least the current sync clock, so a user whose own rows are all older than the global sync horizon is not told to reset on every pull.

The rows a user receives:

1. Their own grants with `change_seq > cursor`, **including revoked ones**. A revoked grant puts the document ID in `removed`.
2. For each of their live grants that is new or changed since the cursor: the full document row and **all** grants on it, regardless of `change_seq`. A newly shared document has older sequence numbers than the cursor, so they must be sent in full.
3. Document rows and grants with `change_seq > cursor` on documents where they hold a live grant, including trashed rows and purge tombstones. A purged document goes in `removed`.
4. Their own `document_user_state` with `change_seq > cursor`.
5. Profiles, all taken from `private.profile_visibility` (§4.10), so pull sends exactly the profiles RLS lets the user read. These are the user's own profile and every co-user's profile whose `change_seq > cursor`, **plus** the visible profile of every principal named by a grant returned in this page under rules 1–3, as its principal or its `granted_by`, regardless of the profile's `change_seq`. (`granted_by` was added by maintainer decision, 2026-12-03, so that a sharer who has since left still has a name on "shared by".) A user's own revoked grant on a document they lost names nobody they can still see, so it sends no one else's profile. (A newly added collaborator's profile usually has an older `change_seq` than the cursor; the cursor alone cannot tell what is new to this client.) A profile tombstone (§4.2) reaches collaborators this way: account deletion revokes the user's grants in the same transaction, and those revoked grants name the profile. A tombstone also goes to every user holding a live grant on a document the deleted user ever held a grant on, revoked grants included, so a user who left a document before deleting their account still shows as "Unknown user" on their comments there (maintainer decision, 2026-12-03). Only tombstones widen: a live user's profile changes reach only the users they share a live grant with. The client replaces its cached profile with the tombstone.

The client applies each page in one Dexie transaction. For every ID in `removed` it deletes metadata, grants, and personal state, and calls `clearPersistence` for `{id}` and `{id}:comments`. It then deletes every cached profile, other than the user's own, that no grant it still holds names (revoked grants included), so the name and email of someone the user no longer shares anything with do not stay on the device, a deleted account's included (maintainer decision, 2026-12-03). Rows with pending local outbox entries are not overwritten by pulled values until those entries resolve **(call)**. This is safe because each push result carries the current server row (§6.3), which the client applies when the entry resolves.

### 6.5 Sync horizon and resets

- Tombstones (revoked grants, purge tombstones) and `applied_mutations` are kept for **180 days** **(call)**, then hard-deleted by `pg_cron`. Profile tombstones are never hard-deleted (§4.2). The horizon is the **highest `change_seq` among tombstones that have been hard-deleted** (stored in a one-row `sync_horizon` table and raised by each cleanup run). Any cursor below it may have missed a deletion.
- A pull with a cursor below the horizon returns `reset_required`. The client then does a full pull from cursor 0, and drops local metadata and content for any document not in the result. Unsynced outbox entries are kept and pushed first.

### 6.6 Purge

Three paths run the same SQL function, `purge_document(id)`: the owner's "Delete forever", a `pg_cron` job (daily) for documents with `deleted_at < now() - interval '30 days'`, and account deletion (§2), which purges the user's unshared documents whether live or trashed. Only the first requires the document to be trashed.

In one transaction, in this order, it:

- sets `purged_at` and blanks `title` (first, so the owner rule in §4.4 no longer applies to this document),
- deletes `document_content` rows,
- revokes all grants,
- deletes `document_user_state`,
- revokes share links and invites,
- stamps `change_seq` on every touched row.

It also issues a `NOTIFY` so Hocuspocus drops connections and unloads the documents (§7.2).

---

## 7. Yjs content and comments

### 7.1 Document names

- `doc:{uuid}` holds the content. The Tiptap/ProseMirror fragment is in the `Y.Doc`. The title is not stored in the `Y.Doc`.
- `doc:{uuid}:comments` holds the comment threads.

The content doc also has a map, `sessionUsers`, from each editing session's Yjs client ID to its user's ID, written with that session's first own edit (`docs/superpowers/specs/2027-01-01-overlapping-edits-design.md`, §5). Anyone who can edit can write anything there, so it is only a hint for showing a name, never used for permissions.

Client persistence keys: `attachPersistence(doc, '{uuid}')` and `attachPersistence(doc, '{uuid}:comments')`. Every clear path clears both.

### 7.2 Hocuspocus server

- **`onAuthenticate`:**
  1. Verify the JWT against Supabase JWKS (`jose`).
  2. Parse the document name. Reject unknown formats.
  3. Load the document. Reject if missing or purged (reason `not_found`).
  4. Call `effective_role(user, 'document', id)`. Reject if null.
  5. If the document is trashed: reject unless the role is `owner` (reason `trashed`, so the client can show "Moved to trash by {name}"). The owner is admitted read-only for both doc kinds.
  6. Otherwise set `connection.readOnly` by role: content is read-only for viewer and commenter; comments are read-only for viewer.
- **Persistence:** Hocuspocus's Database extension `fetch`/`store` against `document_content`, with `debounce: 2000`, `maxDebounce: 10000` **(call)**. `store` runs in one transaction: it locks the document's name, merges the stored state into the open document, so a second server's edits are kept (5.14, [design](2026-12-29-two-server-saves-design.md)), and upserts `Y.encodeStateAsUpdate(doc)` **in a single statement that only writes if the document is live** (e.g. `insert … select … where exists (select 1 from documents where id = $1 and deleted_at is null and purged_at is null) on conflict … do update`). A debounced or on-unload store that fires after trash or purge therefore writes nothing, so purge can never be undone by a late save. A save that fails is tried again after the same `debounce` until one works, and a shutdown waits at most 25 seconds for the documents still unsaved (5.15, [design](2026-12-29-retry-failed-save-design.md)). After a content (not comments) store that wrote a row, it calls `touch_content_edited(id)` (§4.3). `fetch` returns the stored state for live and trashed documents (so the owner can read Trash) and nothing for purged or missing ones.
- **A document created offline:** the client connects a provider only after the document's `document.create` has been applied (its row has `syncState: 'synced'`). Until then, content lives only in local persistence. Once connected, the local state syncs up.
- **Access changes while connected:** triggers on `access_grants` and `documents` send `pg_notify('access_changed', document_id)`. The server `LISTEN`s, re-runs the checks from `onAuthenticate` for every open connection on that document, and then:
  - closes the connection with a reason code if access is now refused;
  - sets `readOnly` if write access was lowered;
  - **closes the connection with a reconnect reason if write access was raised** (for example on restore, or a viewer made editor). Updates a client sent while read-only were dropped by the server, and the provider will not resend them on the same connection; reconnecting runs a fresh sync so they are exchanged. (A client may still hold refused edits from before; §2 "Losing write access while offline" resets those.)

  Trash closes every connection except the owner's, which becomes read-only. Purge closes all connections and unloads the document. If the server's `LISTEN` connection drops, notifications sent while it was down are lost, so after re-establishing `LISTEN` it re-runs these checks for **every** open connection.

- **Token expiry:** the provider receives the token as a function, so reconnects use a fresh token. An existing connection is not dropped at token expiry **(call)**; permission changes are enforced through `access_changed` instead.
- **Garbage collection:** the server keeps Yjs `gc` on (the default) in V1.
- **Account deletion endpoint** (maintainer decision, 2026-12-02). Deleting a Supabase Auth user needs the service-role key, so it runs here rather than as an RPC. The server gets a single HTTP route, `POST /account/delete`, through Hocuspocus's `onRequest` hook, with CORS limited to the web origin and the desktop `app://` origin. It:
  1. verifies the access token against Supabase JWKS (`jose`), as in `onAuthenticate`, and requires a recent sign-in: the token's `amr` claim must hold an `oauth` entry whose `timestamp` is within the last 5 minutes **(call)**, otherwise it answers `401` with `reauthentication_required`. (`iat` is not used: a refreshed token gets a new `iat` without a new sign-in.) The client starts that sign-in with `signInWithOAuth` and provider parameters that ask the user to authenticate again (Google `prompt=login`; GitHub has no equivalent and may sign a user who is already signed in to GitHub straight back in, which is accepted);
  2. calls `_account_deletion_preview(user_id)` (the server-only form of the §8 RPC) and answers `409` with the blocking documents if any are shared;
  3. deletes the user through the Supabase Auth admin API (`DELETE /auth/v1/admin/users/{id}`) with plain `fetch` and the service-role key (no new dependency). It is always a hard delete: the endpoint never sets `should_soft_delete`, because a soft delete updates the Auth row instead of deleting it, so the trigger below never fires. A `404` means the user is already deleted and counts as success, so a client that lost the first response can retry;
  4. closes every open connection of that user.

  The cleanup itself is not in the endpoint. A `before delete` trigger on `auth.users` runs `delete_account_data(user_id)` (`security definer`, callable by no client role) **(call)**. In the Auth delete's transaction, it locks the user's owned documents, raises if any is shared, purges the unshared ones, revokes the user's other grants, deletes their personal state, and turns the profile into a tombstone. Because this lives in the trigger, the deletion is atomic (§2), the endpoint is safe to retry, and a user deleted from the Supabase dashboard gets the same checks and cleanup. If the trigger raises, the admin API returns only a generic "Database error deleting user", so the endpoint cannot tell why (maintainer decision, 2026-12-03). It re-runs the preview: if anything blocks (a document became shared after the first check), it answers `409` with the list. If nothing blocks, the failure was transient (a deadlock with another user's share, or an ownership transfer racing the deletion), so it retries the delete up to 3 times with a short backoff, then answers `503` so the client offers "Try again".

### 7.3 Copying

1. While online, the client calls `authorize_copy(source_id)`. The RPC returns `ok` if the caller has a live grant on a live document and either `allow_copies` is true or the caller is the owner. A trashed document is not live, so it cannot be copied from Trash.
2. The client reads the source's current ProseMirror JSON from its local `Y.Doc`, builds a fresh `Y.Doc` for the new ID through the shared Tiptap schema, and attaches persistence.
3. The client enqueues `document.create` with title `"Copy of {title}"`. Content uploads through Hocuspocus once the create is applied (§7.2).

The JSON→`Y.Doc` conversion must use packages already in the approved stack. If Tiptap's collaboration packages don't expose it, ask before adding anything.

### 7.4 Comments document structure

```
Y.Map 'threads': threadId → Y.Map {
  id, createdBy, createdAt,
  anchor: number[],         // the letters it is about, in doc:{id}: client, clock, length, for each run
  quote: string,            // text at creation, shown if its text is gone
  quoteLength?: number,     // the text's full length, when quote was cut short
  resolvedAt?: string, resolvedBy?: string,
  comments: Y.Array<Y.Map { id, authorId, body: string, createdAt, editedAt?, deletedAt? }>
}
```

- IDs are UUIDv7. `body` is plain text in V1 **(call)**.
- A deleted account's comments, threads and `resolvedBy` stay as they are, and the UI shows their author from the profile tombstone as "Unknown user" (maintainer decision, 2026-12-02; label changed 2026-12-03, §4.2). Erasing their text would mean rewriting the comments `Y.Doc`, which `CLAUDE.md` forbids, so it is not offered.
- Anchors are Yjs IDs, not a Tiptap mark, so commenters need no write access to content. The editor renders highlights as decorations. Ordinary edits give text new IDs, so every editor records where text moves, in the content doc's `textMoveSessions` (`docs/adr/0006-recording-where-text-moves.md`).
- **Known limitation:** the server enforces _who may write_ the comments doc, but not _which threads_ a writer changes. A modified client with commenter rights could edit or delete other people's comments. The UI only allows editing or deleting your own comments, and resolving is allowed for editor+ and the thread author. Server-side validation of comment updates is a possible later hardening.

---

## 8. Online-only RPCs (TanStack Query)

| RPC                                                                                           | Who        | Purpose                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `search_profiles(query)`                                                                      | signed in  | Sharing search by email or name; returns at most 10 results, and an exact email match is required for users with no shared documents **(call)**. An exact email can match more than one profile (§4.2) |
| `create_invite(resource_id, email, role)` / `revoke_invite(id)` / `list_invites(resource_id)` | owner      | Email invites                                                                                                                                                                                          |
| `accept_pending_invites()`                                                                    | self       | Called after sign-in                                                                                                                                                                                   |
| `create_share_link(resource_id, role, expires_at?)` → raw token                               | owner      | The token is shown once                                                                                                                                                                                |
| `revoke_share_link(id)` / `list_share_links(resource_id)`                                     | owner      |                                                                                                                                                                                                        |
| `redeem_share_link(token)` → `document_id`                                                    | signed in  | Creates or upgrades the grant; the client then pulls                                                                                                                                                   |
| `authorize_copy(source_id)`                                                                   | live grant | §7.3                                                                                                                                                                                                   |
| `account_deletion_preview()`                                                                  | self       | Read-only. Returns the caller's shared owned documents (which block deletion), the unshared ones that would be purged, and the invites and share links that would be revoked (§2)                      |

Account deletion itself is not an RPC; it is the Hocuspocus server's `POST /account/delete` (§7.2).

Any RPC that creates or changes grants stamps `change_seq` so the changes reach clients through pull.

---

## 9. V2 and scale readiness

- **Groups and projects:** add new `principal_type` / `resource_type` values and teach `effective_role` about them. Tables, RLS, RPCs, and Hocuspocus do not change shape. The single owner grant (ADR 0001) may then name a group or project as its principal, so a team space can own documents without a person being the owner.
- **Version history:** add a `document_versions(document_id, kind, id, state bytea, created_at, created_by, label)` table holding full saved states (with `gc` on, these are full copies rather than Yjs snapshots). Nothing in V1 has to change.
- **Multiple Hocuspocus instances:** saves merge (§7.2), so two servers, as during a deploy, keep each other's edits. Live editing across them would need the Redis extension, which is a new dependency and needs approval. `access_changed` notifications already reach every instance through Postgres.
- **Large documents:** if full-state saves become costly, move §3.2 to the update-log approach behind the same `fetch`/`store` hooks.
- **Metadata write volume:** see the §4.1 scale note.
- **Account settings** (maintainer, 2026-12-17): V1 keeps every user setting per device (Theme, the rail, Show all threads). V2 may save them to the account: a table only its user can read and write (not `profiles`, which collaborators read), synced through the outbox and pull. On a device's first sync, the account's value wins, and an unset one takes the device's. The preferences store keeps its local copy, which the theme script reads before render.

---

## 10. Testing requirements (beyond `CLAUDE.md`)

- **Local Supabase integration:**
  - every op in §6.2: allowed, forbidden, trashed, purged, and the owner-rule cases
  - the owner rule: a second owner grant is impossible, zero owner grants is impossible for a non-purged document, purge passes
  - `grant.transferOwnership`: old owner becomes editor, new owner's `source_link_id` cleared, rejected for a target without a live grant
  - replaying a `mutation_id` returns the same result, and a `document.create` replayed after `applied_mutations` pruning returns `applied`
  - the pull completeness cases in §6.4: new share, revoke, trash, restore, purge, ownership transfer, and profiles of newly added collaborators
  - concurrent writers never produce a skipped `change_seq` (two connections committing interleaved)
  - for every user in a world built through the RPCs (shared, left, revoked, transferred-then-left, trashed, purged, deleted account), a full pull holds exactly the documents, grants and profiles RLS lets them select; and the access views stay views that plan as index lookups (ADR 0002)
  - share-link revoke cascade
  - `grant.leave` for each non-owner role, and rejection for the owner
  - invite acceptance, and that invites cannot carry the owner role
  - `touch_content_edited` throttles to once per 15 minutes, skips non-live documents, and does not bump `version`
  - account deletion: refused while the user owns a shared document (and allowed once it is transferred, or every collaborator is revoked); purges unshared live and trashed documents with their invites and share links; revokes the user's other grants and deletes their personal state; leaves a profile tombstone that pull delivers to collaborators, and to the collaborators of documents the user had already left, while a live user's profile changes do not reach former collaborators; a document shared concurrently makes it fail; a tombstoned caller is refused by `apply_mutations`, `pull_changes` and the §8 RPCs; `account_deletion_preview` matches what the deletion does
- **Vitest + `fake-indexeddb`:**
  - outbox coalescing
  - merge rules for personal state
  - conflict marking
  - `removed` handling calls `clearPersistence` for both docs
  - `reset_required`
  - converting snake_case push results and pull pages to the camelCase Dexie rows
  - only one tab runs the sync worker, and another takes over when it closes
- **In-process Hocuspocus:**
  - role → `readOnly` mapping for both doc kinds
  - `POST /account/delete`: rejects a bad token; answers `401 reauthentication_required` when the token's last OAuth sign-in is older than 5 minutes, including a freshly refreshed token from an old sign-in; answers `409` with the blocking documents; deletes the Auth user (never a soft delete) and closes the user's connections; treats a `404` from the admin API as success; after a failed delete, answers `409` if the re-run preview blocks, otherwise retries and answers `503` once retries run out; `onAuthenticate` refuses a tombstoned profile
  - rejection for purged documents, and for trashed documents except the owner (read-only)
  - `access_changed` downgrade and disconnect; trash keeps the owner's connection read-only; raised write access forces a reconnect
  - re-checking every connection after the `LISTEN` connection is re-established
  - a debounced store that fires after trash or purge writes nothing
  - a document created offline connects after its create syncs
- **Two-`Y.Doc` convergence:** comment threads with relative anchors under concurrent content edits.
- **Playwright:**
  - an offline editor's edits survive trash → restore
  - an offline editor's edits are discarded after purge
  - a revoked user's offline edits never land
  - a downgraded editor's offline edits never land, and are offered as a copy only when `allow_copies` is on
  - the owner can read a trashed document, including offline, without restoring it
  - account deletion: the warnings list what will be lost, a shared document blocks it until transferred, and another signed-in device clears its local data once it finds the account gone

---

## 11. Left to the builder

- Exact PL/pgSQL bodies, function signatures beyond those named, and error-message wording.
- How migrations are split across files, as long as each component's migration is self-contained and ordered.
- Batch and page sizes, and sync-worker retry and backoff timing.
- How the UI presents conflicts, trashed documents, and "Moved to trash".
- Index tuning beyond the indexes listed.

## 12. Maintainer actions

### Approved deviations from `CLAUDE.md` (maintainer, 2026-12-01)

- `change_seq` comes from the single-row `sync_clock` counter (§4.1), not a Postgres sequence, so commit order matches number order and pulls cannot skip changes.
- The Postgres extensions `citext` and `pg_cron` are approved.

`CLAUDE.md` was updated to match both on 2026-12-01.

### Plan review decisions (maintainer, 2026-12-02)

- **Single owner:** exactly one owner per document, held as an access grant (ADR 0001); ownership transfers immediately via `grant.transferOwnership`; editors still cannot share; `documents.created_by` dropped. `CLAUDE.md` updated to match.
- **Trash:** the owner can read a trashed document read-only, without restoring it.
- **Last edited:** a throttled `content_edited_at` (about 15-minute accuracy), with no "edited by".
- **Archive** stays in V1.
- **Offline edits after losing write access** are never kept; they are offered as a copy only when `allow_copies` is on.
- **Titles** use last-write-wins in server-apply order.
- `profiles.email` is not unique; one sync worker per origin via Web Locks; profile delivery in pull, post-pruning replay safety, purge ordering, `LISTEN` recovery, and `clearAllPersistence` as specified above.
- Vocabulary follows `GLOSSARY.md`.

### Account deletion decisions (maintainer, 2026-12-02)

- **In scope for V1.** It was listed as a non-goal; that line was not a maintainer decision. Data export stays a non-goal.
- **Shared documents block deletion** until transferred (or every collaborator is revoked). "Shared" means another principal holds a live grant on a live document; pending invites, unredeemed share links and trashed documents do not block.
- **Unshared documents are purged**, live or trashed.
- **Immediate**, with no grace period, after warnings about everything that will be lost and a typed confirmation.
- **Runs on the Hocuspocus server** (`POST /account/delete`), not a Supabase Edge Function, so the stack is unchanged.
- **The profile becomes a permanent tombstone** ("Unknown user" since 2026-12-03, originally "Deleted user"); comments stay and show that name.
- **Confirmed by signing in again** (2026-12-03). After the typed phrase, the user signs in again with their OAuth provider, and the endpoint refuses a token whose last sign-in is over 5 minutes old (§7.2). An emailed one-time code was considered and rejected: production email from Supabase needs a custom SMTP provider and a verified domain.
- **The endpoint retries transient failures** (2026-12-03). Because the Auth admin API hides the database error, a failed delete re-runs the preview: blocking documents mean `409`, none mean up to 3 retries, then `503` (§7.2).
- **Tombstones reach former collaborators** (2026-12-03). Pull also sends a tombstone to everyone on a document the deleted user ever held a grant on (§6.4 rule 5), and the client deletes cached profiles that no grant it holds names (§6.4). Together they keep a deleted user's name and email from lingering on devices that were no longer collaborating with them.

### Access rule (maintainer, 2026-12-03)

- **One access rule.** Who can access a resource, and whose profiles a user can see, live in `private.access` and `private.profile_visibility` (§4.10, ADR 0002). RLS, pull and sharing search all read them, and RLS on profiles now allows everything pull sends.
- **`granted_by` names a sharer** for profile visibility and pull rule 5 (§6.4).
- **"Unknown user"** replaces "Deleted user" for a tombstone, and is also how the client shows a profile it does not have (§4.2). A deleted user's revoked grants are still hard-deleted after 180 days, because the two cases look the same to the user.

### Share links and direct grants (maintainer, 2026-12-02)

- Redeeming a share link never changes a direct grant (§4.8), so revoking a link never removes access the owner gave directly.

### Wire format (maintainer, 2026-12-02)

- Push and pull envelopes and rows are snake_case, as built; op payloads stay camelCase; `packages/sync` converts (§6.3).

### Migrations and schema

- Every table, RLS policy, RPC, and `pg_cron` job here is a migration: notify before writing each one, and push them yourself.
- The comment anchors avoid a Tiptap schema change. If highlighting later needs a mark, that is a schema change and needs a notification first.
