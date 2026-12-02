# Architecture spec: domain model and database (V1)

Status: draft for maintainer approval · 2026-12-01

This spec defines coauthor's V1 domain model, the Postgres schema, the Dexie schema, the metadata sync protocol, and how Yjs content is stored and authorized. It is the reference agents build from, one component per task. It builds on `CLAUDE.md` and does not repeat its rules; where this spec is silent, `CLAUDE.md` governs.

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
- Account deletion and data export.
- Notifications, mentions.

### Anti-goals (a failure even if it works)

- Permission rules written in more than one place that can drift.
- Any path where a commenter or viewer can change document content.
- A pull that can silently skip a change.
- A trash that loses a collaborator's unsynced edits when the owner restores.
- Treating "Allow copies" as real protection in UI copy or docs.

---

## 2. Domain model

| Entity                      | What it is                                                                  | Owner on client   | Synced how    |
| --------------------------- | --------------------------------------------------------------------------- | ----------------- | ------------- |
| **Profile**                 | A user's display identity (name, avatar, email), created from OAuth sign-up | Dexie (read-only) | Pulled        |
| **Document**                | A metadata row: title, flags, trash state. Content lives in Yjs.            | Dexie             | Outbox + pull |
| **Document content**        | The rich-text body, a Yjs doc named `doc:{id}`                              | `Y.Doc`           | Hocuspocus    |
| **Document comments**       | Comment threads, a second Yjs doc named `doc:{id}:comments`                 | `Y.Doc`           | Hocuspocus    |
| **Access grant**            | A user's role on a resource                                                 | Dexie             | Outbox + pull |
| **Personal document state** | One user's starred / archived / last-opened for one document                | Dexie             | Outbox + pull |
| **Invite**                  | A pending grant for an email address with no matching user yet              | TanStack Query    | Online RPC    |
| **Share link**              | A revocable token granting a role to any signed-in user who opens it        | TanStack Query    | Online RPC    |

### Roles and capabilities

Roles are ranked `viewer < commenter < editor < owner`. A document may have any number of owners; it must always have at least one.

| Capability                                        | viewer | commenter | editor | owner               |
| ------------------------------------------------- | ------ | --------- | ------ | ------------------- |
| Open document, read content and comments          | ✓      | ✓         | ✓      | ✓                   |
| Write comments (`doc:{id}:comments`)              |        | ✓         | ✓      | ✓                   |
| Write content (`doc:{id}`), rename                |        |           | ✓      | ✓                   |
| Leave (remove own access)                         | ✓      | ✓         | ✓      | ✓ unless last owner |
| Make a copy (when `allow_copies`)                 | ✓      | ✓         | ✓      | ✓                   |
| Make a copy (when not `allow_copies`)             |        |           |        | ✓                   |
| Share: grants, invites, share links, change roles |        |           |        | ✓                   |
| Toggle `allow_copies`                             |        |           |        | ✓                   |
| Trash, restore, delete forever                    |        |           |        | ✓                   |
| See document in Trash                             |        |           |        | ✓                   |

Editors cannot share **(call)**.

### Document lifecycle

```
           create                trash (owner)            purge (owner "Delete forever",
  (none) ─────────► live ─────────────────────► trashed ──  or 30 days after trash) ──► purged
                     ▲                            │
                     └──────── restore (owner) ───┘
```

- **live:** normal.
- **trashed:** `deleted_at` set. Hidden from every list except owners' Trash. Nobody can open it; Hocuspocus refuses and drops connections. Grants and personal state are kept. Collaborators' devices keep local content (so unsynced edits made before they learned of the trash survive a restore). In the UI a user who had it open sees "Moved to trash by {name}".
- **restored:** `deleted_at` cleared; everything resumes, and any unsynced local edits sync.
- **purged:** irreversible. Content rows deleted, grants revoked, personal state deleted, metadata reduced to a tombstone (`purged_at`). Every device that sees the tombstone calls `clearPersistence` for both Yjs docs and removes metadata. Unsynced edits are discarded.

**Revoking a user's access** is the deliberate way to cut someone off: the server rejects their connections (so offline edits never land) and their device clears metadata and local content on its next pull.

**Leaving** is a user revoking their own grant. It behaves exactly like revocation for that user: the document disappears from their lists, local metadata and content are cleared immediately (not waiting for sync), and any unsynced edits are discarded. The UI confirms first, and warns if there are unsynced edits. The last owner cannot leave; they must make someone else an owner first, or trash the document.

### Copies

- Any user may copy a document they can open, if `allow_copies` is true or they are an owner. Copying requires being online.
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
  id            uuid primary key references auth.users(id) on delete cascade,
  display_name  text not null,
  avatar_url    text,
  email         citext not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  change_seq    bigint not null
);
create index on profiles (email);
```

- Created by a trigger on `auth.users` insert, from OAuth metadata. The ID comes from Supabase Auth (the one synced entity whose ID is not client-generated).
- Identity **(call)**: rely on Supabase's automatic identity linking (on by default), so signing in with Google and GitHub using the same verified email yields one user. `email` gets a unique index. Invites match only a confirmed email (`auth.users.email_confirmed_at is not null`).
- Read-only to clients in V1; refreshed from OAuth metadata on sign-in **(call)**.

### 4.3 `documents`

```sql
create table documents (
  id            uuid primary key,                 -- client UUIDv7
  title         text not null default '' check (char_length(title) <= 500),
  allow_copies  boolean not null default true,
  created_by    uuid not null references profiles(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,                      -- trashed
  deleted_by    uuid references profiles(id),
  purged_at     timestamptz,                      -- tombstone
  version       integer not null default 1,
  change_seq    bigint not null
);
create index on documents (deleted_at) where deleted_at is not null and purged_at is null;
```

- On purge: `title` set to `''`, `purged_at` set, everything else kept as a tombstone.
- No `owner_id` column: ownership is a grant.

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
```

- One row per (resource, principal). Revoking sets `revoked_at`; granting again clears it and sets the new role (the row is revived, not duplicated).
- `resource_id` is polymorphic and has no FK. A trigger checks that the referenced row exists for `resource_type = 'document'`.
- **Last-owner rule:** any change that would leave a non-purged document with zero live owner grants is rejected.
- Share-link grants: revoking a share link revokes every grant with that `source_link_id` whose role has not since been changed by an owner **(call)**. An owner changing a link-sourced grant's role clears `source_link_id`, making it a direct grant.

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
  role           text not null check (role in ('viewer','commenter','editor','owner')),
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

- Redeeming requires a signed-in user and creates (or upgrades, never downgrades) a grant with `source_link_id`.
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
- Rows older than the sync horizon (§6.5) are pruned by `pg_cron`.

### 4.10 Permission helper (single source of truth)

```sql
create function role_rank(role text) returns int ...;              -- viewer 1 … owner 4
create function effective_role(p_user uuid, p_resource_type text, p_resource_id uuid)
  returns text ...;                                                 -- null if no live grant
create function has_role(p_user uuid, p_resource_type text, p_resource_id uuid, p_min text)
  returns boolean ...;
```

- `effective_role` reads live grants only. In V2 this is the one place that learns about group principals and project inheritance.
- RLS policies, every RPC, and the Hocuspocus server (by calling these functions over its Postgres connection) use these functions. **No other code computes a role.**
- Document state (trashed or purged) is checked separately by callers, because owners can still see trashed documents in Trash.

### 4.11 RLS summary

| Table                                                 | select (authenticated)                                               | insert / update / delete |
| ----------------------------------------------------- | -------------------------------------------------------------------- | ------------------------ |
| `profiles`                                            | own row, or users sharing a live grant on any common document        | none                     |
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
  documents: 'id, changeSeq, deletedAt, purgedAt, syncState',
  accessGrants:
    '[resourceType+resourceId+principalType+principalId], id, [resourceType+resourceId], principalId, syncState',
  documentUserState: '[userId+documentId], userId, lastOpenedAt, starred, archived, syncState',
  profiles: 'id',
  outbox: 'mutationId, createdAt, [entity+entityId+op]',
  syncMeta: 'key', // { key: 'cursor', value }, { key: 'userId', value }
});
```

- Field names mirror Postgres in camelCase. Row types come from `packages/shared`.
- Every synced row also has client-only `syncState: 'synced' | 'pending' | 'conflict'`.
- Grants are keyed locally by (resource, principal), matching the server's unique key, because the server may keep a different `id` than the client generated (revived row, or two owners granting offline). The client always adopts the `id` the server returns **(call)**.
- The local DB is per signed-in user. Signing out or switching users **(call)**: first push the outbox if online; if entries remain (offline or rejected), show how many changes would be lost and require explicit confirmation before clearing the previous user's Dexie data and all `y-indexeddb` stores.
- Views are local queries: **All** (live, not archived), **Recent** (by `lastOpenedAt`), **Starred**, **Archived**, and **Trash** (trashed and caller is owner).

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

### 6.2 Mutation ops

| Op                 | Payload                                                                      | Who                                          | Server effect                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `document.create`  | `{ id, title, allowCopies, ownerGrantId }`                                   | any user                                     | Insert document and an owner grant for the caller (using `ownerGrantId`)                                                  |
| `document.update`  | `{ id, patch: { title?, allowCopies? } }`                                    | title: editor+; allowCopies: owner           | Per-field last-write-wins                                                                                                 |
| `document.trash`   | `{ id }`                                                                     | owner                                        | Set `deleted_at = now()`, `deleted_by`                                                                                    |
| `document.restore` | `{ id }`                                                                     | owner                                        | Clear `deleted_at`, `deleted_by`                                                                                          |
| `document.purge`   | `{ id }`                                                                     | owner, document must be trashed              | Purge (§6.6)                                                                                                              |
| `grant.set`        | `{ id, resourceId, principalId, role }`                                      | owner                                        | Upsert by (resource, principal); revives a revoked row                                                                    |
| `grant.revoke`     | `{ resourceId, principalId }`                                                | owner                                        | Set `revoked_at`; delete that user's personal state for the document                                                      |
| `grant.leave`      | `{ resourceId }`                                                             | self, any live role; last-owner rule applies | Set `revoked_at` on the caller's own grant; delete their personal state. Redeeming a share link later grants access again |
| `userState.set`    | `{ documentId, starred?, starredChangedAt?, archived?, archivedChangedAt? }` | self, live grant                             | Merge per §4.5                                                                                                            |
| `userState.touch`  | `{ documentId, openedAt }`                                                   | self, live grant                             | `last_opened_at = greatest(...)`                                                                                          |

Copying is a `document.create` preceded by the online RPC `authorize_copy(source_id)` (§7.3).

### 6.3 Push: `apply_mutations(batch jsonb) returns jsonb`

- The client sends up to N pending entries in `createdAt` order (N = 50 **(call)**).
- The server processes them in order, in one transaction. A mutation that fails validation or permission does **not** abort the batch; it gets a `rejected` result. Each mutation's result (`applied` + the resulting row, or `rejected` + reason code) is stored in `applied_mutations`.
- **Conflicts:** `baseVersion` is compared with the row's `version`. A mismatch alone does not reject; fields are last-write-wins in server-apply order. Mutations are **rejected** only for: no permission, document trashed (except `restore`/`purge`), document purged, last-owner violation, or invalid payload.
- **Every result, applied or rejected, carries the current server row** (or `null` if the caller can no longer see it). This is how the client gets server truth for that row; it does not rely on a later pull, because the pull cursor may already be past that row's `change_seq`.
- **Client handling of results** **(call)**:
  - The outbox entry is removed on any result.
  - If no other pending entries exist for that row, the returned row replaces the local one (`syncState: 'synced'`, or removed if `null`).
  - If other entries are still pending, the returned row is kept as the row's server base, and the later entries' results will carry newer rows.
  - A rejected mutation marks the row `syncState: 'conflict'` with the reason until the user dismisses it; the UI never drops it silently. Later pending entries for the same row are still sent and get their own results.
  - A rejected `document.create` keeps its local `y-indexeddb` content and offers "Retry" or "Discard" (discard calls `clearPersistence`).
- `version` increments on every applied change to a row.
- Reason codes: `forbidden`, `not_found`, `trashed`, `purged`, `last_owner`, `invalid`.

### 6.4 Pull: `pull_changes(cursor bigint, limit int) returns jsonb`

Returns `{ documents, grants, userState, profiles, removed, cursor, hasMore }` or `{ resetRequired: true }`.

The rows a user receives:

1. Their own grants with `change_seq > cursor`, **including revoked ones**. A revoked grant puts the document ID in `removed`.
2. For each of their live grants that is new or changed since the cursor: the full document row and **all** grants on it, regardless of `change_seq`. A newly shared document has older sequence numbers than the cursor, so they must be sent in full.
3. Document rows and grants with `change_seq > cursor` on documents where they hold a live grant, including trashed rows and purge tombstones. A purged document goes in `removed`.
4. Their own `document_user_state` with `change_seq > cursor`.
5. Profiles of the user and of every principal on a document they can see, when new to them or changed.

The client applies each page in one Dexie transaction. For every ID in `removed` it deletes metadata, grants, and personal state, and calls `clearPersistence` for `{id}` and `{id}:comments`. Rows with pending local outbox entries are not overwritten by pulled values until those entries resolve **(call)**. This is safe because each push result carries the current server row (§6.3), which the client applies when the entry resolves.

### 6.5 Sync horizon and resets

- Tombstones (revoked grants, purge tombstones) and `applied_mutations` are kept for **180 days** **(call)**, then hard-deleted by `pg_cron`. The horizon is the **highest `change_seq` among tombstones that have been hard-deleted** (stored in a one-row `sync_horizon` table and raised by each cleanup run). Any cursor below it may have missed a deletion.
- A pull with a cursor below the horizon returns `resetRequired`. The client then does a full pull from cursor 0, and drops local metadata and content for any document not in the result. Unsynced outbox entries are kept and pushed first.

### 6.6 Purge

Two paths run the same SQL function, `purge_document(id)`: the owner's "Delete forever", and a `pg_cron` job (daily) for documents with `deleted_at < now() - interval '30 days'`.

In one transaction it:

- deletes `document_content` rows,
- revokes all grants,
- deletes `document_user_state`,
- revokes share links and invites,
- sets `purged_at`, blanks `title`, and stamps `change_seq`.

It also issues a `NOTIFY` so Hocuspocus drops connections and unloads the documents (§7.2).

---

## 7. Yjs content and comments

### 7.1 Document names

- `doc:{uuid}` holds the content. The Tiptap/ProseMirror fragment is in the `Y.Doc`. The title is not stored in the `Y.Doc`.
- `doc:{uuid}:comments` holds the comment threads.

Client persistence keys: `attachPersistence(doc, '{uuid}')` and `attachPersistence(doc, '{uuid}:comments')`. Every clear path clears both.

### 7.2 Hocuspocus server

- **`onAuthenticate`:**
  1. Verify the JWT against Supabase JWKS (`jose`).
  2. Parse the document name. Reject unknown formats.
  3. Load the document. Reject if missing, trashed, or purged (reason `trashed` / `not_found`, so the client can show "Moved to trash by {name}").
  4. Call `effective_role(user, 'document', id)`. Reject if null.
  5. Set `connection.readOnly` by role: content is read-only for viewer and commenter; comments are read-only for viewer.
- **Persistence:** Hocuspocus's Database extension `fetch`/`store` against `document_content`, with `debounce: 2000`, `maxDebounce: 10000` **(call)**. `store` upserts `Y.encodeStateAsUpdate(doc)` **in a single statement that only writes if the document is live** (e.g. `insert … select … where exists (select 1 from documents where id = $1 and deleted_at is null and purged_at is null) on conflict … do update`). A debounced or on-unload store that fires after trash or purge therefore writes nothing, so purge can never be undone by a late save. `fetch` likewise returns nothing for non-live documents.
- **A document created offline:** the client connects a provider only after the document's `document.create` has been applied (its row has `syncState: 'synced'`). Until then, content lives only in `y-indexeddb`. Once connected, the local state syncs up.
- **Access changes while connected:** triggers on `access_grants` and `documents` send `pg_notify('access_changed', document_id)`. The server `LISTEN`s, re-runs the checks from `onAuthenticate` for every open connection on that document, and either updates `readOnly` or closes the connection with a reason code. Trash and purge close all connections; purge also unloads the document.
- **Token expiry:** the provider receives the token as a function, so reconnects use a fresh token. An existing connection is not dropped at token expiry **(call)**; permission changes are enforced through `access_changed` instead.
- **Garbage collection:** the server keeps Yjs `gc` on (the default) in V1.

### 7.3 Copying

1. While online, the client calls `authorize_copy(source_id)`. The RPC returns `ok` if the caller has a live grant on a live document and either `allow_copies` is true or the caller is an owner.
2. The client reads the source's current ProseMirror JSON from its local `Y.Doc`, builds a fresh `Y.Doc` for the new ID through the shared Tiptap schema, and attaches persistence.
3. The client enqueues `document.create` with title `"Copy of {title}"`. Content uploads through Hocuspocus once the create is applied (§7.2).

The JSON→`Y.Doc` conversion must use packages already in the approved stack. If Tiptap's collaboration packages don't expose it, ask before adding anything.

### 7.4 Comments document structure

```
Y.Map 'threads': threadId → Y.Map {
  id, createdBy, createdAt,
  anchorFrom: Uint8Array,   // Y.encodeRelativePosition, relative to doc:{id}'s fragment
  anchorTo:   Uint8Array,
  quote: string,            // text at creation, shown if the anchor collapses
  resolvedAt?: string, resolvedBy?: string,
  comments: Y.Array<Y.Map { id, authorId, body: string, createdAt, editedAt?, deletedAt? }>
}
```

- IDs are UUIDv7. `body` is plain text in V1 **(call)**.
- Anchors are Yjs relative positions, not a Tiptap mark, so the content schema is unchanged. The editor renders highlights as decorations.
- **Known limitation:** the server enforces _who may write_ the comments doc, but not _which threads_ a writer changes. A modified client with commenter rights could edit or delete other people's comments. The UI only allows editing or deleting your own comments, and resolving is allowed for editor+ and the thread author. Server-side validation of comment updates is a possible later hardening.

---

## 8. Online-only RPCs (TanStack Query)

| RPC                                                                                           | Who        | Purpose                                                                                                                                         |
| --------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_profiles(query)`                                                                      | signed in  | Sharing search by email or name; returns at most 10 results, and an exact email match is required for users with no shared documents **(call)** |
| `create_invite(resource_id, email, role)` / `revoke_invite(id)` / `list_invites(resource_id)` | owner      | Email invites                                                                                                                                   |
| `accept_pending_invites()`                                                                    | self       | Called after sign-in                                                                                                                            |
| `create_share_link(resource_id, role, expires_at?)` → raw token                               | owner      | The token is shown once                                                                                                                         |
| `revoke_share_link(id)` / `list_share_links(resource_id)`                                     | owner      |                                                                                                                                                 |
| `redeem_share_link(token)` → `document_id`                                                    | signed in  | Creates or upgrades the grant; the client then pulls                                                                                            |
| `authorize_copy(source_id)`                                                                   | live grant | §7.3                                                                                                                                            |

Any RPC that creates or changes grants stamps `change_seq` so the changes reach clients through pull.

---

## 9. V2 and scale readiness

- **Groups and projects:** add new `principal_type` / `resource_type` values and teach `effective_role` about them. Tables, RLS, RPCs, and Hocuspocus do not change shape.
- **Version history:** add a `document_versions(document_id, kind, id, state bytea, created_at, created_by, label)` table holding full saved states (with `gc` on, these are full copies rather than Yjs snapshots). Nothing in V1 has to change.
- **Multiple Hocuspocus instances:** this would need the Redis extension, which is a new dependency and needs approval. `access_changed` notifications already reach every instance through Postgres.
- **Large documents:** if full-state saves become costly, move §3.2 to the update-log approach behind the same `fetch`/`store` hooks.
- **Metadata write volume:** see the §4.1 scale note.

---

## 10. Testing requirements (beyond `CLAUDE.md`)

- **Local Supabase integration:**
  - every op in §6.2: allowed, forbidden, trashed, purged, and the last-owner case
  - replaying a `mutation_id` returns the same result
  - the pull completeness cases in §6.4: new share, revoke, trash, restore, purge
  - concurrent writers never produce a skipped `change_seq` (two connections committing interleaved)
  - share-link revoke cascade
  - `grant.leave` for each role, and rejection for the last owner
  - invite acceptance
- **Vitest + `fake-indexeddb`:**
  - outbox coalescing
  - merge rules for personal state
  - conflict marking
  - `removed` handling calls `clearPersistence` for both docs
  - `resetRequired`
- **In-process Hocuspocus:**
  - role → `readOnly` mapping for both doc kinds
  - rejection for trashed or purged documents
  - `access_changed` downgrade and disconnect
  - a debounced store that fires after purge writes nothing
  - a document created offline connects after its create syncs
- **Two-`Y.Doc` convergence:** comment threads with relative anchors under concurrent content edits.
- **Playwright:**
  - an offline editor's edits survive trash → restore
  - an offline editor's edits are discarded after purge
  - a revoked user's offline edits never land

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

### Migrations and schema

- Every table, RLS policy, RPC, and `pg_cron` job here is a migration: notify before writing each one, and push them yourself.
- The comment anchors avoid a Tiptap schema change. If highlighting later needs a mark, that is a schema change and needs a notification first.
