# Server Presence Check Implementation Plan (task 4.1a)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the collaboration server decides whose presence a state is: it writes the connection's user ID into every presence state, keeps only known fields, and stops one user changing or removing another user's presence.

**Architecture:** a pure function in `apps/server/src/presence.ts` cleans one incoming awareness update (the `states` map and `removedClients` set Hocuspocus 4.9 decodes for its `beforeHandleAwareness` hook), given the sender's user ID, the document kind, and a lookup from client ID to the user who owns it. `createCollabServer` wires it into `beforeHandleAwareness`, building the lookup from the document's connections. The `PresenceState` type that 4.1b's web client also uses lives in `packages/shared`.

**Tech Stack:** TypeScript, `@hocuspocus/server` 4.9.0, `@hocuspocus/provider` 4.9.0 (dev, tests), `yjs` 13.6.33, Vitest, local Supabase (the existing server tests).

**Spec:** `docs/superpowers/specs/2026-12-11-presence-design.md` (approved 2026-12-11), section "4.1a: the server's presence check".

## Global Constraints

- **Branch:** `feat/presence-check`, in the worktree `../coauthor-presence-check` (the design is already committed there). Never commit to `main` or touch `production`.
- **Files:** only `apps/server/src/**` and `packages/shared/src/**`. Anything else: stop and ask.
- **Dependencies:** none added, removed or changed. Tests drive awareness through `HocuspocusProvider` (`provider.awareness`, `provider.setAwarenessField`); `y-protocols` is not a dependency of `apps/server` and is not added.
- **No migration, no content schema change**, no `CONTENT_SCHEMA_VERSION` change.
- **Presence state, exactly:** `{ user: { id: <connection's context.userId> }, cursor: <cleaned cursor> }`. Every other field (`name`, `color`, `lastSelection`, anything) is dropped.
- **Cursor:** kept only if it is a plain object with `anchor` and `head`, each a plain (non-array, non-null) object whose `JSON.stringify` is at most **1024** characters; otherwise `null`. A missing `cursor` also becomes `null`.
- **Ownership rule:** a state or a removal for a client ID owned by a connection of a **different user** is dropped. Owned by the same user, or by nobody: allowed (same-user takeover is intended).
- **Comments document** (`context.kind === 'comments'`): every state and every removal is dropped.
- **No context** (server-internal update): left unchanged.
- **The hook never throws** on any state content.
- **Code style:** named exports, no `any`, `GLOSSARY.md` terms.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` passes with local Supabase running (`pnpm supabase start`).

## Review Focus

1. **The normal client state has no `user` at all** (4.1b never writes one): it must arrive stamped, not dropped. Pinned in Task 1 (`stamps a state with no user`).
2. **One update carrying several client IDs**, some the sender's and some another user's: each is judged on its own, the allowed ones still arrive. Pinned in Task 1 (`judges each client in one update separately`).
3. **`cursor: null`** (what `yCursorPlugin` sends when the editor loses focus) stays a valid state with `cursor: null`, so the avatar remains. Pinned in Task 1 (`keeps a null cursor`).
4. **Junk cursor values** (a string, a number, an array, positions that are arrays or `null`) become `null` without throwing. Pinned in Task 1 (`cleans malformed cursors to null`).
5. **An outdated-schema client** (read-only for its version, not its role) keeps its presence. Same code path as a viewer; pinned in Task 2 (`a read-only connection's presence reaches peers`, run for a viewer and for an outdated editor).

---

### Task 1: The presence type and the cleaning function

**Files:**

- Create: `packages/shared/src/presence.ts`
- Modify: `packages/shared/src/index.ts` (add `export * from './presence';`)
- Create: `apps/server/src/presence.ts`
- Test: `apps/server/src/presence.test.ts` (pure unit tests, no database)

**Interfaces:**

- Produces (`@coauthor/shared`):
  ```ts
  /** A Yjs relative position as `Y.relativePositionToJSON` writes it. */
  export type RelativePositionJSON = Record<string, unknown>;
  export type PresenceCursor = { anchor: RelativePositionJSON; head: RelativePositionJSON };
  /** A presence (awareness) state as peers receive it: `user` is always set by the server. */
  export type PresenceState = { user: { id: Uuid }; cursor: PresenceCursor | null };
  ```
- Produces (`apps/server/src/presence.ts`):

  ```ts
  export const MAX_POSITION_LENGTH = 1024;
  export function cleanCursor(value: unknown): PresenceCursor | null;
  export function checkPresence(update: {
    userId: Uuid;
    kind: DocumentKind;
    /** Mutated in place: Hocuspocus re-encodes what is left. */
    states: Map<number, Record<string, unknown>>;
    /** Mutated in place. */
    removedClients: Set<number>;
    /** The user whose connection owns a client ID on this document, or null if none does. */
    ownerOf: (clientId: number) => Uuid | null;
  }): void;
  ```

- [ ] **Step 1: Write the failing tests** in `apps/server/src/presence.test.ts`

  Use `alice = '018f0000-0000-7000-8000-00000000000a'`, `bob = '018f0000-0000-7000-8000-00000000000b'`, a valid cursor `C = { anchor: { type: { client: 1, clock: 2 }, assoc: 0 }, head: { type: { client: 1, clock: 5 }, assoc: 0 } }`, and a helper `run(states, removed, { kind = 'content', owners = {} })` that calls `checkPresence` with `userId: alice` and `ownerOf: (id) => owners[id] ?? null`, returning the mutated `states` and `removedClients`.

  - `stamps a state with no user`: `{ 7: { cursor: C } }` → `states.get(7)` equals `{ user: { id: alice }, cursor: C }`.
  - `replaces a claimed user and drops other fields`: `{ 7: { user: { id: bob, name: 'Bob', color: '#ff0000' }, cursor: C, lastSelection: { x: 1 }, extra: 'x' } }` → equals `{ user: { id: alice }, cursor: C }` exactly (`toStrictEqual`).
  - `keeps a null cursor`: `{ 7: { cursor: null } }` → `{ user: { id: alice }, cursor: null }`; `{ 7: {} }` → same.
  - `cleans malformed cursors to null`: each of `'x'`, `3`, `[]`, `{ anchor: C.anchor }`, `{ anchor: [], head: C.head }`, `{ anchor: null, head: C.head }`, `{ anchor: { pad: 'a'.repeat(1100) }, head: C.head }` → `cursor: null`, `user` stamped, no throw.
  - `drops a state for another user's client ID`: owners `{ 7: bob }`, state for 7 → `states.has(7)` is false.
  - `allows the same user's client ID` (takeover): owners `{ 7: alice }` → state kept and stamped.
  - `allows an unowned client ID`: owners `{}` → kept.
  - `judges each client in one update separately`: states for 7 and 8, owners `{ 8: bob }` → 7 kept, 8 dropped.
  - `drops a removal of another user's client ID, keeps one of the same user's`: removed `{7, 8}`, owners `{ 7: bob, 8: alice }` → `removedClients` is `{8}`. An unowned removal is kept.
  - `drops everything on the comments document`: `kind: 'comments'`, a state for 7 (unowned) and removal of 8 (owned by alice) → both empty.

- [ ] **Step 2: Run the tests to see them fail**

  Run: `pnpm --filter @coauthor/server exec vitest run src/presence.test.ts`
  Expected: FAIL, `./presence` cannot be resolved.

- [ ] **Step 3: Add the types to `packages/shared/src/presence.ts`** and export them from `index.ts`, as in Interfaces. A file comment says this is the presence state peers receive (presence design, 4.1a) and that it is not part of the content schema.

- [ ] **Step 4: Implement `cleanCursor` and `checkPresence` in `apps/server/src/presence.ts`**

  `checkPresence`: on `kind === 'comments'` clear both collections and return. Otherwise, for each state: delete it if `ownerOf(id)` is a user other than `userId`, else `states.set(id, { user: { id: userId }, cursor: cleanCursor(state.cursor) })` (a new object, so no client field survives). For each removal: delete it if owned by another user. A plain object for `cleanCursor` means `typeof v === 'object' && v !== null && !Array.isArray(v)`. Module comment: why per user, not per connection (design, "Why per user").

- [ ] **Step 5: Run the tests to see them pass**

  Run: `pnpm --filter @coauthor/server exec vitest run src/presence.test.ts`
  Expected: all pass.

- [ ] **Step 6: Commit**

  ```bash
  git add packages/shared/src/presence.ts packages/shared/src/index.ts apps/server/src/presence.ts apps/server/src/presence.test.ts
  git commit -m "feat(server): clean presence states: stamp the user, keep known fields, guard other users' client IDs"
  ```

---

### Task 2: The hook on the server, tested end to end

**Files:**

- Modify: `apps/server/src/server.ts` (add `beforeHandleAwareness` to the `Server` configuration)
- Test: `apps/server/src/server.test.ts` (new `describe('presence', …)`, reusing its `connect`, `synced`, `sharedDocument`, users and `afterEach`)

**Interfaces:**

- Consumes: `checkPresence` (Task 1), `ConnectionContext` (`server.ts`), Hocuspocus's `beforeHandleAwarenessPayload<ConnectionContext>` (`context`, `document`, `states`, `removedClients`).
- Produces: nothing new for later tasks; 4.1b relies on the behaviour.

- [ ] **Step 1: Write the failing integration tests** in `server.test.ts`

  Add two helpers in the test file: `extend connect` with an optional `clientId` (set `doc.clientID` before creating the provider, so a test can reuse another client's ID), and `peerState(peer, clientId)` → `peer.provider.awareness?.getStates().get(clientId)`. Every test calls `startServer()` and `sharedDocument()` first, as the existing tests do; `C` and `C2` are two distinct valid cursors as in Task 1. Wait with `vi.waitFor`; to show something does **not** arrive, first wait for a positive control in the same test, then assert absence.

  - `a state arrives stamped with the sender's user and only known fields`: editor and owner on one shared document, both synced. The editor calls `provider.setAwarenessField('user', { id: owner.id, name: 'Owner' })`, `setAwarenessField('cursor', C)` and `setAwarenessField('extra', 1)`. The owner's `peerState` for the editor's `doc.clientID` equals `{ user: { id: editor.id }, cursor: C }`.
  - `a connection cannot change another user's presence`: owner (victim) synced, sets cursor `C`; the editor's peer view shows it (control). An attacker connection as the commenter with `clientId` = the victim's, setting `cursor` to a different value five times (so its clock is above the victim's and Hocuspocus would otherwise accept it). After a later change by the victim that the editor sees (control), the editor's `peerState` for that client still has `user.id === owner.id` and the victim's cursor.
  - `a connection cannot remove another user's presence`: as above, the attacker sets its local state to `null` (`provider.awareness.setLocalState(null)`) after bumping its clock; the editor still sees the victim's state.
  - `the same user can take over their own client ID`: the editor connects twice on separate sockets with the same `clientId`, the first still open; the second sets cursor `C2`; the owner sees `C2` under `user.id === editor.id`.
  - `a read-only connection's presence reaches peers`: `it.each` over the viewer (normal version) and the editor connected with `schemaVersion: '0'` (outdated, read-only, as the existing outdated-client test does); each sets cursor `C`; the owner sees `{ user: { id }, cursor: C }`.
  - `presence on the comments document reaches no one`: owner and editor on `documentName(id, 'comments')`; editor sets cursor; meanwhile both are also on the content document, where the same change is seen (control); on comments, the owner's `peerState` for the editor's client is `undefined`.
  - `a malformed cursor arrives as null with the rest of the state`: editor sets `cursor` to `'x'`; owner sees `{ user: { id: editor.id }, cursor: null }`.
  - `closing a connection removes its presence for peers`: editor sets cursor, owner sees it; the editor's provider is destroyed; the owner's `peerState` becomes `undefined`.

- [ ] **Step 2: Run them to see them fail**

  Run (local Supabase running): `pnpm --filter @coauthor/server exec vitest run src/server.test.ts -t presence`
  Expected: the stamping, other-user, comments and malformed tests FAIL; the read-only, takeover and close tests may already pass (Hocuspocus behaviour this task must keep).

- [ ] **Step 3: Add the hook in `createCollabServer`**

  `beforeHandleAwareness({ context, document, states, removedClients })`: return if `context` is undefined; otherwise call `checkPresence` with `userId: context.userId`, `kind: context.kind`, and an `ownerOf` that finds the connection among `document.getConnections()` whose `document.getClients(connection)` has the client ID and returns its `context.userId` (or `null`). Return a resolved promise (the hook is async in Hocuspocus's types). A comment points to the presence design.

- [ ] **Step 4: Run the presence tests to see them pass**

  Run: `pnpm --filter @coauthor/server exec vitest run src/server.test.ts -t presence`
  Expected: all pass.

- [ ] **Step 5: Run the definition of done**

  Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`
  Expected: all pass, no new lint warnings.

- [ ] **Step 6: Commit**

  ```bash
  git add apps/server/src/server.ts apps/server/src/server.test.ts
  git commit -m "feat(server): check presence before relaying it (task 4.1a)"
  ```

## When finished

Report what was built, the files changed, the tests added, and that there is no migration to push. 4.1b (cursors and avatars in the web app) starts from `main` once this merges.
