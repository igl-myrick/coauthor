# Account Deletion (Database) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the database everything account deletion needs: profile tombstones, refusal of deleted callers, a preview RPC, and an atomic cleanup that runs when the Supabase Auth user is deleted.

**Architecture:** Three migrations, one per task. Task 1 makes profiles able to be tombstones and closes every server path to a tombstoned or missing profile. Task 2 adds the read-only preview and `delete_account_data(user)`, which locks the user's owned documents, refuses if any is shared, and otherwise purges, revokes and tombstones. Task 3 runs that cleanup from a `before delete` trigger on `auth.users`, so deleting the Auth user (through the admin API or the dashboard) and the cleanup commit or fail together.

**Tech Stack:** Postgres 17 (local Supabase), PL/pgSQL, Vitest with `postgres` 3.4.9 in `packages/db-tests`.

**Spec:** `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`: §2 "Account deletion", §4.2, §6.4 rule 5, §6.5, §6.6, §7.2 "Account deletion endpoint", §8 `account_deletion_preview`, §10, §12 "Account deletion decisions".

**Builds on:** the database layer (`feat/database-layer`, PR #3). Branch this task from `main` once that PR is merged: `git worktree add ../coauthor-account-deletion-db -b feat/account-deletion-db main`.

**Not in this plan** (each belongs to its component's own plan; none of those components exists yet):

- `POST /account/delete` on the Hocuspocus server (`apps/server`, spec §7.2). It calls `_account_deletion_preview(uuid)` from Task 2, then the Supabase Auth admin API. The trigger from Task 3 does the cleanup.
- The client flow (`apps/web`, `packages/sync`): pushing the outbox first, the warnings, typed confirmation, and clearing local data on other devices (spec §2).
- Shared types and Dexie (`packages/shared`, `packages/sync`): `profiles` gains `deletedAt` and a nullable `email` when those packages define the profile row. `deleted_at` is not indexed locally, so no new Dexie store keys are needed.

## Global Constraints

- **Migrations:** each is new, made with `pnpm supabase migration new <name>`. Never edit an earlier migration; replace its objects with `create or replace` or `alter`. This plan is the maintainer notification for its three migrations. Never run `supabase db push` or `supabase link`; the maintainer pushes.
- **Functions:** every function is `set search_path = ''` and schema-qualifies everything. Functions that write or read across users are `security definer`.
- **Roles:** no code computes a role except `effective_role` (spec §4.10). "Owns" means `public.has_role(user, 'document', id, 'owner')`, never `role = 'owner'`.
- **Shared** (spec §2): a document is shared when it is live (`deleted_at is null and purged_at is null`) and a principal other than the owner holds a live grant (`revoked_at is null`). Pending invites, unredeemed share links and trashed documents never make a document shared.
- **Tombstone** (spec §4.2): `deleted_at = now()`, `display_name = 'Deleted user'`, `avatar_url = null`, `email = null`. It is never hard-deleted.
- **Errors:** RPCs raise a bare reason code (`raise exception 'forbidden'`). The cleanup's refusal is exactly `account_has_shared_documents`: the endpoint matches on it.
- **Privileges:** `authenticated` may execute only the public RPC allowlist in `packages/db-tests/src/privileges.test.ts`; `anon` nothing. Server-only functions are granted to `service_role` only.
- **Wire format:** snake_case keys in returned JSON (spec §6.3).
- **Dependencies:** none added.
- **Done:** `pnpm supabase db reset`, then `pnpm format:check && pnpm typecheck && pnpm lint && pnpm test` all pass.

## Review Focus

- **Retry.** The endpoint may run twice, and `delete_account_data` may be called for an already deleted user. The second call does nothing and does not raise (Task 2).
- **Brand-new user** with no documents and no grants. Deletion succeeds and leaves only the tombstone (Task 2).
- **Trashed shared document.** It never blocks deletion even though collaborators' grants are still live, and it is purged (Task 2).
- **Only revoked grants, or only invites and links.** A document whose sole other grant is revoked, or that has only a pending invite and an unused share link, is unshared: it is purged, and its invite and link revoked (Task 2).
- **Signing up again with the same email.** A new Auth user gets a fresh, live profile, and a pending invite to that email still converts. The old tombstone is untouched (Task 3).

---

### Task 1: Profile tombstones and refusing deleted callers

**Files:**

- Create: `supabase/migrations/<ts>_profile_tombstones.sql`
- Test: `packages/db-tests/src/tombstones.test.ts`

**Interfaces:**

- Consumes: `_require_user()` (`20261202235620_sharing_rpcs.sql:76`); `apply_mutations`, `pull_changes` (current bodies in `20261203000040_scheduled_jobs.sql`); `_m_grant_set` (`20261202234755_grant_mutations_purge.sql:27`); `search_profiles` (`20261202235620_sharing_rpcs.sql`).
- Produces:
  - `public.profiles.deleted_at timestamptz`, with `email` nullable;
  - check constraint `profiles_email_unless_deleted`: `deleted_at is not null or email is not null`;
  - `profiles_id_fkey` dropped;
  - `public._require_user()` now raises `forbidden` unless the caller has a profile with `deleted_at is null`.

- [ ] **Step 1: Write the failing tests** in `tombstones.test.ts`. Use a local helper `tombstone(id)` that runs `update public.profiles set deleted_at = now(), display_name = 'Deleted user', avatar_url = null, email = null where id = ${id}` as `sql`.

```ts
it('a profile may drop its email only as a tombstone', async () => {
  const u = await createUser();
  await expect(sql`update public.profiles set email = null where id = ${u}`).rejects.toThrow(
    /profiles_email_unless_deleted/,
  );
  await tombstone(u); // succeeds
});

it('a tombstoned caller is refused by apply_mutations, pull_changes and the sharing RPCs', async () => {
  const u = await createUser();
  const { docId } = await seedDocument(u);
  await tombstone(u);
  await expect(
    applyAs(u, [
      await mutation('document.create', {
        id: await newId(),
        title: 'x',
        allowCopies: true,
        ownerGrantId: await newId(),
      }),
    ]),
  ).rejects.toThrow(/forbidden/);
  await expect(pullAs(u, 0)).rejects.toThrow(/forbidden/);
  await expect(
    asUser(u, (tx) => tx`select public.create_share_link(${docId}, 'viewer', null)`),
  ).rejects.toThrow(/forbidden/);
  await expect(asUser(u, (tx) => tx`select public.search_profiles('a')`)).rejects.toThrow(
    /forbidden/,
  );
});

it('a caller with no profile at all is refused', async () => {
  const ghost = await newId(); // a JWT sub with no profile row
  await expect(pullAs(ghost, 0)).rejects.toThrow(/forbidden/);
});

it('grant.set to a tombstoned principal is rejected invalid', async () => {
  const [owner, gone] = [await createUser(), await createUser()];
  const { docId } = await seedDocument(owner);
  await tombstone(gone);
  const [r] = await applyAs(owner, [
    await mutation('grant.set', {
      id: await newId(),
      resourceId: docId,
      principalId: gone,
      role: 'viewer',
    }),
  ]);
  expect(r).toMatchObject({ status: 'rejected', reason: 'invalid' });
});

it('search_profiles never returns a tombstone, even one still holding a live grant', async () => {
  const [me, gone] = [await createUser(), await createUser({ name: 'Zelda Tomb' })];
  const { docId } = await seedDocument(me);
  await seedGrant(docId, gone, 'viewer'); // live grant kept on purpose, to test the explicit filter
  await tombstone(gone);
  const rows = await asUser(me, (tx) => tx`select public.search_profiles('Deleted') as p`);
  expect(rows).toHaveLength(0);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm --filter @coauthor/db-tests exec vitest run src/tombstones.test.ts`
Expected: FAIL. The check constraint does not exist (the email update succeeds), and the tombstoned calls succeed.

- [ ] **Step 3: Write the migration** (`pnpm supabase migration new profile_tombstones`). It contains:
  - The table change: `alter table public.profiles drop constraint profiles_id_fkey, alter column email drop not null, add column deleted_at timestamptz, add constraint profiles_email_unless_deleted check (deleted_at is not null or email is not null)`, with a comment saying why the foreign key goes (spec §4.2: the Auth row is deleted, the profile stays).
  - `create or replace` of `_require_user()`: the caller's profile must exist with `deleted_at is null`, otherwise `forbidden`. It stays `stable`.
  - `create or replace` of `apply_mutations` and `pull_changes`: the bodies from `20261203000040_scheduled_jobs.sql`, unchanged except that `v_user uuid := auth.uid();` plus its `if v_user is null` check becomes `v_user uuid := public._require_user();`.
  - `create or replace` of `_m_grant_set`: the body unchanged except that the profile check also requires `deleted_at is null`.
  - `create or replace` of `search_profiles`: add `and p.deleted_at is null` to its `where`.

`create or replace` keeps existing grants, so the migration ends with no new `grant` lines.

- [ ] **Step 4: Reset and run the tests**

Run: `pnpm supabase db reset`, then `pnpm --filter @coauthor/db-tests exec vitest run`
Expected: all pass, the existing suites included.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations packages/db-tests/src/tombstones.test.ts
git commit -m "feat(db): profile tombstones; refuse deleted and missing callers"
```

---

### Task 2: Deletion preview and cleanup

**Files:**

- Create: `supabase/migrations/<ts>_account_deletion.sql`
- Test: `packages/db-tests/src/account-deletion.test.ts`
- Modify: `packages/db-tests/src/privileges.test.ts` (add `account_deletion_preview` to `RPCS`)

**Interfaces:**

- Consumes: Task 1's tombstone columns and `_require_user()`; `purge_document(uuid)` (current body in `20261202235620_sharing_rpcs.sql`, which revokes invites and links); `_revoke_user_grant(document_id uuid, principal uuid)`; `has_role`.
- Produces:
  - `public._account_deletion_preview(p_user uuid) returns jsonb`, `stable`, `security definer`, execute granted to `service_role` only. It returns:

    ```json
    {
      "blocking": [{ "id": "…", "title": "…" }],
      "to_purge": [{ "id": "…", "title": "…", "deleted_at": null }],
      "invites": [{ "id": "…", "resource_id": "…", "email": "…", "role": "…" }],
      "share_links": [{ "id": "…", "resource_id": "…", "role": "…" }]
    }
    ```
    - `blocking`: the user's owned, shared documents.
    - `to_purge`: every other non-purged owned document, trashed ones included.
    - `invites`: live (not accepted, not revoked) invites on `to_purge` documents.
    - `share_links`: live (not revoked) share links on `to_purge` documents.

    Arrays are ordered by `title, id`, and every key is present even when its array is empty.

  - `public.account_deletion_preview() returns jsonb`: `_account_deletion_preview(public._require_user())`. Granted to `authenticated`.
  - `public._is_shared_document(p_document_id uuid, p_owner uuid) returns boolean`, `stable`, `security definer`, no client grants. It is the Global Constraints definition of shared, written once and used by both functions below.
  - `public.delete_account_data(p_user uuid) returns void`, `security definer`, no grants to any client role. It:
    1. returns without effect if the profile is missing or already tombstoned;
    2. locks the user's owned non-purged documents with `for update`, ordered by `id`;
    3. raises `account_has_shared_documents` if any is shared;
    4. runs `purge_document` on each;
    5. calls `_revoke_user_grant` for every remaining live grant the user holds;
    6. deletes their remaining `document_user_state`;
    7. tombstones the profile.

- [ ] **Step 1: Write the failing tests** in `account-deletion.test.ts`. Run `delete_account_data` as `sql`, i.e. `sql\`select public.delete_account_data(${u})\``.

```ts
it(
  'preview lists shared documents as blocking and the rest, trashed included, as to_purge, with their invites and links',
);
// owner owns: shared (editor grant to b), solo (no other grant), trashed (viewer grant to b, then document.trash),
// onlyRevoked (grant to b, then revoked), linkOnly (pending invite + unused share link).
// Expect blocking = [shared]; to_purge = [linkOnly, onlyRevoked, solo, trashed] (by title);
// invites = [linkOnly's invite]; share_links = [linkOnly's link]. account_deletion_preview() as owner equals _account_deletion_preview(owner).

it('delete_account_data refuses while a shared document is owned, and changes nothing');
// expect rejects /account_has_shared_documents/; the profile has deleted_at null, every document unpurged, b's grant live.

it('after transfer, or after revoking every collaborator, deletion goes through');
// transfer `shared` to b via grant.transferOwnership, or grant.revoke b → delete succeeds.

it(
  'purges unshared documents, revokes the user’s other grants, deletes their personal state, and tombstones the profile',
);
// documents: purged_at set for solo, trashed, onlyRevoked and linkOnly; linkOnly's invite and link have revoked_at set.
// A grant the user held on someone else's document is revoked; their document_user_state rows are gone.
// profiles row: { display_name: 'Deleted user', email: null, avatar_url: null }, deleted_at set.

it('a collaborator’s next pull delivers the tombstone with the revoked grant');
// b and the user share a document b owns. After deletion, pullAs(b, cursorBefore) has the user's grant
// (revoked_at set) in grants, and the user's profile in profiles with deleted_at set and email null.

it('a second call is a no-op'); // Review Focus: retry. Call twice; the second doesn't throw and changes no change_seq.

it('a brand-new user is deleted down to the tombstone'); // Review Focus: no documents, no grants.

it('a document shared concurrently makes the deletion fail');
// Reserve a connection and begin. As b, redeem a share link on the user's `solo` document (takes a share lock
// on it), uncommitted. Start delete_account_data (it waits on the lock). Commit the redeem.
// Expect the deletion to reject /account_has_shared_documents/. Same pattern as the concurrent-retry test
// in mutations-documents.test.ts.

it('a tombstone survives cleanup_tombstones'); // Spec §6.5. Backdate deleted_at by 181 days, run cleanup, and the row remains.
```

Each `it` lists its setup and assertions as comments. Write them out with the harness helpers (`createUser`, `seedDocument`, `seedGrant`, `applyAs`, `mutation`, `pullAs`, `currentCursor`, and the `createInvite`/`createLink` pattern from `sharing.test.ts`).

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @coauthor/db-tests exec vitest run src/account-deletion.test.ts`
Expected: FAIL with `function public.delete_account_data(uuid) does not exist`.

- [ ] **Step 3: Write the migration** (`pnpm supabase migration new account_deletion`) with the three functions in Produces.
  - Find owned documents through the user's live grants (`access_grants where principal_type = 'user' and principal_id = p_user and revoked_at is null`) filtered by `has_role(..., 'owner')`, not by scanning `documents`.
  - In `delete_account_data`, take the locks in their own statement, and check `_is_shared_document` in a later one. Under read committed, the later statement takes a fresh snapshot, so it sees a grant committed while the lock was awaited. That is what makes the concurrency test pass. Every path that can add a grant already locks the document: `grant.set` through `_m_owned_live_document`, `redeem_share_link` with `for share`, and `accept_pending_invites` with `for share of d`.
  - End with the privilege grants named in Produces.

- [ ] **Step 4: Add `account_deletion_preview` to `RPCS` in `privileges.test.ts`, then reset and run the whole suite**

Run: `pnpm supabase db reset`, then `pnpm --filter @coauthor/db-tests exec vitest run`
Expected: all pass, including `privileges.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations packages/db-tests/src
git commit -m "feat(db): account deletion preview and atomic cleanup"
```

---

### Task 3: Run the cleanup when the Auth user is deleted

**Files:**

- Create: `supabase/migrations/<ts>_auth_user_delete_trigger.sql`
- Modify: `packages/db-tests/src/harness.ts` (add `deleteAuthUser`)
- Test: `packages/db-tests/src/account-deletion.test.ts` (new `describe('deleting the Auth user')`)

**Interfaces:**

- Consumes: `delete_account_data(uuid)` from Task 2; Task 1's `_require_user()`.
- Produces:
  - trigger function `public._on_auth_user_delete() returns trigger`, `security definer`. It runs `perform public.delete_account_data(old.id)` and returns `old`.
  - trigger `account_cleanup_on_delete`, `before delete on auth.users for each row`.
  - harness `deleteAuthUser(id: string): Promise<void>`, which deletes the row as `supabase_auth_admin` (the existing `authAdmin()` connection), as GoTrue does.

- [ ] **Step 1: Write the failing tests**

```ts
describe('deleting the Auth user', () => {
  it(
    'runs the cleanup in the same transaction: the auth row is gone, the profile is a tombstone, unshared documents are purged',
  );
  it(
    'fails as a whole while a shared document is owned: the auth row and the profile are untouched',
  );
  // await expect(deleteAuthUser(u)).rejects.toThrow(/account_has_shared_documents/);
  // auth.users still has the row; profiles.deleted_at is null.
  it('a token issued before the deletion can do nothing');
  // after deleteAuthUser(u): pullAs(u, 0) and applyAs(u, [...]) reject /forbidden/ (Task 1's refusal, end to end).
  it(
    'signing up again with the same email gives a fresh live profile, and a pending invite still converts',
  );
  // Review Focus. createUser({ email }) after deletion → new id, deleted_at null; createInvite to that email
  // made before the deletion converts via accept_pending_invites; the old tombstone is unchanged.
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @coauthor/db-tests exec vitest run src/account-deletion.test.ts`
Expected: FAIL. The auth row is deleted but the profile is not tombstoned, and the shared-document case does not reject.

- [ ] **Step 3: Write the migration** (`pnpm supabase migration new auth_user_delete_trigger`) and `deleteAuthUser`. Comment the trigger: it is why a deletion from the dashboard gets the same checks (spec §7.2). The deferred stamping and owner-check triggers already run as `security definer` (R1), so committing as `supabase_auth_admin` is safe.

- [ ] **Step 4: Reset and run the whole suite, then the full checks**

Run: `pnpm supabase db reset`, then `pnpm format:check && pnpm typecheck && pnpm lint && pnpm test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations packages/db-tests/src
git commit -m "feat(db): clean up and tombstone on Auth user delete"
```

When finishing, report the three migrations the maintainer needs to push, and that the endpoint and client flow remain for `apps/server` and `apps/web`.
