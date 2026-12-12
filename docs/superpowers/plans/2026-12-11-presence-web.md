# Cursors and Avatars Implementation Plan (task 4.1b)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** collaborators see each other's carets and selections on the page, labelled with names in their color, and a "Here now" avatar stack in the document header. Presence must come back within about two seconds after any reconnect.

**Architecture:** the content manager gives each open document a **presence handle** that outlives its providers. Every provider the connection creates gets a fresh `Awareness`, passed in through the provider's `awareness` option. Before that awareness publishes, the handle raises its clock above the previous one's and copies the local state across. The handle shows the editor and the header one stable view: the current awareness's states, plus anyone who left in the last 3 seconds, and change events from whichever awareness is current. A Tiptap extension in `packages/editor` wraps `yCursorPlugin` around that handle. `PresenceAvatars` reads the same handle through `useSyncExternalStore`.

**Tech Stack:** TypeScript, React, Tiptap 3.35.1, `@tiptap/y-tiptap` 3.3.1 (`yCursorPlugin`, `yCursorPluginKey`), `@hocuspocus/provider` 4.9.0, `yjs` 13.6.33, `y-protocols` 1.0.7 (types only), Vitest, React Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-11-presence-design.md`, section "4.1b: cursors and avatars in the web app" (approved 2026-12-11; the `cursor` field and the client-ID remedy were updated with this plan).

## Global Constraints

- **Branch:** `feat/presence-web` in the worktree `../coauthor-presence-web`, from `main` at `9771bbd` (4.1a merged). Never commit to `main` or touch `production`.
- **Files:** only `apps/web/**` and `packages/editor/src/**`. Anything in `apps/server` or `packages/shared`: stop and ask.
- **Dependencies:** none added, removed or changed. `y-protocols` is imported only as a type (`import type { Awareness } from 'y-protocols/awareness'`), and only if it already resolves from the importing package. If it doesn't, construct `Awareness` through what `@hocuspocus/provider` re-exports, or stop and ask.
- **No content schema change:** no node, mark or attribute; `CONTENT_SCHEMA_VERSION` unchanged; `schema.test.ts` untouched.
- **The client never writes `user`** into its local presence state. Only `cursor` (written by `yCursorPlugin`) goes out. A remote state is drawn or counted only if `state.user.id` is a string; `cursor` missing and `cursor: null` are treated alike.
- **No names, emails or avatar URLs in awareness.** Names come from Dexie via `personFor` (`apps/web/src/sharing/collaborators.ts`); unknown → "Unknown user", color `gray`.
- **Data ownership:** awareness is the owner of presence. Nothing copies it into Zustand, Dexie or TanStack Query.
- **Grace period:** a user whose last state disappears stays shown for **3000 ms**, and the hold is dropped if a state for that user comes back.
- **Recovery:** after a refusal-then-resume, an `unavailable` retry, or a socket drop, peers see this user's presence again, and this user sees theirs again, within **2000 ms** of the new provider authenticating. The editor instance is not recreated.
- **Colors:** `avatarColor(id)`; rendered through CSS variables (`--co-highlight-<preset>` as `Avatar.css` does), never hex. Label text meets **4.5:1** on its background in both `coauthor-dark` and `coauthor-light`.
- **Release:** releasing a document's last lease sets its local presence state to `null` before the provider goes.
- **Styling:** ply and `PLY.md` only, plus custom CSS on ply/`--co-*` variables. Phone layout per design system §4.5: presence is one avatar with a count.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` with local Supabase running, plus `pnpm test:e2e` (the skeleton test changes).

## Review Focus

1. **Two tabs of the same user.** Each tab has a different `doc.clientID` but the same user ID. The other tab must not appear as "someone else here" in the avatars (dedupe by user ID, omit own user ID, not just own client ID), but its caret is drawn: it is another place this user is working. Pinned in Task 4 (`omits every state of this user`) and Task 2 (`draws another client of the same user`).
2. **A remote state with `cursor` but no `user`** (an old client, or the window before the server's stamp arrives in tests): not drawn, not counted, no throw. Pinned in Task 2 and Task 4.
3. **A profile arriving after the cursor is drawn** (pull brings a new collaborator): the label changes from "Unknown user" to the name without a keystroke. Pinned in Task 3 (`redraws when the people map changes`).
4. **Releasing while offline:** setting local state to `null` when there's no provider must not throw, and the next acquire starts clean. Pinned in Task 1 (`release with no provider`).
5. **A cursor pointing into content this device hasn't received yet:** `relativePositionToAbsolutePosition` returns null and nothing is drawn. Covered by the plugin; pinned in Task 2's convergence test (`no caret before the content arrives`).

---

### Task 1: The presence handle and the reconnect proof

The design's first step. It is proven against the real server before anything else is built. **Checkpoint: after this task, stop and report to the maintainer** (see the end of the task).

**Files:**

- Create: `apps/web/src/content/presence-handle.ts`
- Modify: `apps/web/src/content/content-connection.ts` (pass the handle's fresh `Awareness` to each provider, and tell the handle when a provider goes)
- Modify: `apps/web/src/content/content-manager.ts` (one handle per entry; `lease.presence`; clear on last release)
- Test: `apps/web/src/content/presence-handle.test.ts` (unit, in-memory `Awareness` pairs)
- Test: `apps/web/src/content/content-manager.live.test.ts` (extend; real in-process server, as today)

**Interfaces:**

- Produces (`presence-handle.ts`):
  ```ts
  export const PRESENCE_GRACE_MS = 3000;
  /** A remote presence state as the app reads it; `user` may be missing (not yet stamped). */
  export type RemotePresence = { clientId: number; userId: Uuid | null; cursor: unknown };
  export type PresenceHandle = {
    /** This device's presence client ID (today `doc.clientID`; Task 1b may change it). */
    readonly clientId: number;
    /** Live states plus users held for PRESENCE_GRACE_MS; excludes `clientId`. Stable between changes. */
    getStates(): ReadonlyMap<number, Record<string, unknown>>;
    /** Whether a provider is connected and authenticated; avatars show nothing when false. */
    isLive(): boolean;
    subscribe(listener: () => void): () => void;
    /** Writes go to the current awareness, and are kept for the next one. */
    getLocalState(): Record<string, unknown> | null;
    setLocalState(state: Record<string, unknown> | null): void;
    setLocalStateField(field: string, value: unknown): void;
    /** For the connection: a fresh Awareness for a new provider, clock raised, local state copied. */
    nextAwareness(): Awareness;
    /** For the connection: the provider for the current awareness authenticated / went away. */
    setLive(live: boolean): void;
    destroy(): void;
  };
  export function createPresenceHandle(options: { doc: Y.Doc; graceMs?: number }): PresenceHandle;
  ```
- Produces (`content-manager.ts`): `ContentLease` gains `readonly presence: PresenceHandle`.
- Consumes: `createContentConnection` gains option `presence: PresenceHandle`.

- [ ] **Step 1: Write failing unit tests** in `presence-handle.test.ts`. Use two `Y.Doc`s and relay awareness updates between handles' awarenesses by hand with `encodeAwarenessUpdate` / `applyAwarenessUpdate`:
  - `a new awareness publishes above the old clock`: set local state on awareness 1, call `nextAwareness()`, and assert a peer that saw awareness 1's update applies awareness 2's first update (the peer's `getStates().get(id)` changes).
  - `copies the local state to the next awareness`.
  - `holds a user for PRESENCE_GRACE_MS after their state goes` (fake timers: present at 2999 ms, gone at 3000 ms).
  - `drops the hold when the user comes back`, under a new client ID too.
  - `getStates is stable between changes` (same reference).
  - `release with no provider`: `setLocalState(null)` before any `nextAwareness()` doesn't throw.

- [ ] **Step 2: Run** `pnpm --filter web test presence-handle`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement `createPresenceHandle`.** Raise the clock by setting `next.meta.set(doc.clientID, { clock: prevClock + 1, lastUpdated: Date.now() })` before the first `setLocalState` on it. This is design candidate 1; the stable handle stands in for rebinding the plugin, so the editor binds once. The held states are kept per user ID, using the last state seen for each.

- [ ] **Step 4: Run** the unit tests. Expected: PASS.

- [ ] **Step 5: Wire it in.** In `content-connection.ts`, create each provider with `awareness: presence.nextAwareness()`; in `onAuthenticated`, call `presence.setLive(true)`; in `dropProvider`, call `presence.setLive(false)` before `destroy()`. In `content-manager.ts`, create one handle per entry, expose it on the lease, call `presence.setLocalState(null)` in `release()` when the lease count reaches 0 (before any close), and `presence.destroy()` in `closeEntry`.

- [ ] **Step 6: Write failing live tests** in `content-manager.live.test.ts`. Two managers (users A and B) share a document; A sets `cursor` through `lease.presence.setLocalStateField`. Each case asserts, within 2000 ms of A's reconnect authenticating, that B's handle has a state with `user.id === A` and A's cursor, and that A's handle has B's:
  - `presence returns after a refusal then resume` (pause, resume).
  - `presence returns after an unavailable retry` (short `retryDelays`, server refuses once with `unavailable`).
  - `presence returns after a socket drop` (close the socket from the server side).
  - `releasing clears this user's presence for peers` (B sees no A state within 2000 ms of A's release; the 3 s hold is B's client view, so read B's underlying awareness or wait past the hold).
  - **Echo probe** (for the checkpoint, not a pass/fail requirement): record whether a sender receives its own state back from the server after an update, and whether another user's connection that writes A's client ID during A's reconnect gap keeps it after A reconnects. Write it as `it.todo`-free assertions of what happens today, with comments; it documents the attack for Task 1b.

- [ ] **Step 7: Run** `pnpm --filter web test content-manager.live`. Expected: the four recovery cases PASS. If either recovery case fails after reasonable fixes to candidate 1, try candidate 2 (one `Awareness` kept across providers, teardown without `destroy()`); if neither meets 2000 ms, stop and report.

- [ ] **Step 8: Run** `pnpm typecheck && pnpm lint && pnpm --filter web test`. Expected: PASS.

- [ ] **Step 9: Commit** `feat(web): presence handle that survives a recreated provider (task 4.1b)`.

- [ ] **Step 10: CHECKPOINT. Stop and report to the maintainer:** which candidate worked, the measured recovery times, what the echo probe showed, and a recommendation for the client-ID fix. Default: client-side. Use a fresh presence ID when the state isn't echoed within N ms, and have the cursor plugin's `awarenessStateFilter` compare against `handle.clientId`. Wait for the maintainer's pick before Task 1b.

---

### Task 1b: The client-ID fix (as the maintainer picks at the checkpoint)

**If client-side** (the default): in `presence-handle.ts`, after `setLive(true)`, if this handle's own state isn't echoed back by the server within a time the probe showed is safe, or the echoed state for `clientId` has a different `user.id`, call `nextAwareness()` with a fresh random 32-bit client ID (set `awareness.clientID`, re-key `meta`), update `clientId`, and notify. Tests in `presence-handle.test.ts` (`moves to a fresh client ID when its state is not echoed`) and `content-manager.live.test.ts` (`a taken client ID doesn't hide this user's presence`: another user's connection writes A's old client ID during A's gap, and B still sees A within 2000 ms of A's reconnect plus the echo wait). Commit `fix(web): move presence to a fresh client ID when it isn't echoed back`.

**If server-side:** stop. It's an `apps/server` change; the maintainer gives notice and the scope, and it gets its own plan amendment.

---

### Task 2: The cursor extension (`packages/editor`)

**Files:**

- Create: `packages/editor/src/presence-cursors.ts`
- Modify: `packages/editor/src/editor-extensions.ts`, `packages/editor/src/index.ts`
- Test: `packages/editor/src/presence-cursors.test.ts`; extend `packages/editor/src/convergence.test.ts`

**Interfaces:**

- Produces:

  ```ts
  export type PresenceSource = {
    readonly clientId: number;
    getStates(): ReadonlyMap<number, Record<string, unknown>>;
    getLocalState(): Record<string, unknown> | null;
    setLocalState(state: Record<string, unknown> | null): void;
    setLocalStateField(field: string, value: unknown): void;
    subscribe(listener: () => void): () => void;
  };
  export type CursorPerson = { name: string; color: PresetColor };
  export const PresenceCursors: Extension<{ source: PresenceSource; describe: (userId: string) => CursorPerson }>;
  /** Asks every editor's cursor plugin to redraw (the people map changed). */
  export function redrawCursors(editor: Editor): void; // setMeta(yCursorPluginKey, { awarenessUpdated: true })
  export function editorExtensions(doc: Y.Doc, presence?: { source: PresenceSource; describe: ... }): Extensions;
  ```

  `PresenceHandle` (Task 1) satisfies `PresenceSource` structurally; `packages/editor` doesn't import from `apps/web`.

- [ ] **Step 1: Write failing tests** (`presence-cursors.test.ts`, a real Tiptap `Editor` on a `Y.Doc` and a fake `PresenceSource`):
  - `draws a caret and label for a remote state with user.id`: the DOM has `.presence-caret[data-color="<preset>"]` whose label text is `describe(id).name`, and a selection decoration with the same `data-color`.
  - `draws nothing for a state without user.id`.
  - `draws another client of the same user`.
  - `does not draw this device's own client ID` (`awarenessStateFilter` compares to `source.clientId`, not `doc.clientID`).
  - `redrawCursors picks up a new describe answer`.
  - `adds no node, mark or attribute`: `getSchema(editorExtensions(doc, presence))` has the same nodes, marks and attributes as `contentSchema`.
  - Convergence (`convergence.test.ts`): two `Y.Doc`s and two editors, with updates applied in different orders. A's cursor is drawn at the same position in B in both orders, and `no caret before the content arrives`.

- [ ] **Step 2: Run** `pnpm --filter @coauthor/editor test presence-cursors convergence`. Expected: FAIL.

- [ ] **Step 3: Implement** `PresenceCursors` with `addProseMirrorPlugins() { return [yCursorPlugin(adapter, { awarenessStateFilter, cursorBuilder, selectionBuilder })] }`. `adapter` is a small object giving `yCursorPlugin` the `Awareness` surface it calls (`getStates`, `getLocalState`, `setLocalState`, `setLocalStateField`, `on`/`off('change')`, `clientID`), backed by the source. Cast it once to `Awareness` with a comment explaining why. `cursorBuilder` returns a `span.presence-caret` with `data-color` and a child `span.presence-label` holding the name. `selectionBuilder` returns `{ class: 'presence-selection', 'data-color': color }`. No inline `style`, and no `user.color` is read.

- [ ] **Step 4: Run** the tests. Expected: PASS.

- [ ] **Step 5: Commit** `feat(editor): presence cursors over a presence source`.

---

### Task 3: Cursors in the web editor, with names, colors and contrast

**Files:**

- Create: `apps/web/src/editor/use-presence-people.ts` (user ID → `CursorPerson`, live from Dexie)
- Create: `apps/web/src/editor/PresenceCursors.css`
- Modify: `apps/web/src/editor/ContentEditor.tsx` (new props `presence`, `describe`; call `redrawCursors` when `describe` changes)
- Modify: `apps/web/src/editor/DocumentScreen.tsx` (pass `lease.presence` and the people map)
- Test: `apps/web/src/editor/use-presence-people.test.tsx`, `apps/web/src/editor/ContentEditor.test.tsx` (extend), `apps/web/src/editor/presence-css.test.ts`

**Interfaces:**

- Consumes: `ContentLease.presence` (Task 1), `PresenceCursors`, `redrawCursors`, `editorExtensions(doc, presence)` (Task 2), `useDocumentCollaborators` and `personFor` (`sharing/collaborators.ts`), `avatarColor`.
- Produces: `usePresencePeople(db, documentId): (userId: string) => CursorPerson`. It returns a function that keeps its identity until the collaborator list changes; unknown IDs get `{ name: 'Unknown user', color: 'gray' }`.

- [ ] **Step 1: Write failing tests:**
  - `use-presence-people`: a known collaborator gives their name and `avatarColor(id)`; an unknown ID gives "Unknown user"/`gray`; the function identity changes when a profile is added in Dexie.
  - `ContentEditor`: `redraws when the people map changes` (render with a source holding a remote state, then rerender with a new `describe`; the label text updates); `the editor is not recreated when presence changes` (same `Editor` instance through `onReady`).
  - `presence-css.test.ts`: for each of the 8 presets in both themes, label text on its background is at least 4.5:1, reading values the same way `theme-css.test.ts` does.

- [ ] **Step 2: Run** them. Expected: FAIL.

- [ ] **Step 3: Implement.** `.presence-caret[data-color=x]` uses `--co-highlight-x` for the caret border and label background, with label text `var(--co-page-color)` (as `Avatar.css` does). `.presence-selection[data-color=x]` uses the same variable at reduced opacity through `color-mix`. If a preset fails 4.5:1, adjust only the label text shade for that preset, and list it in the PR.

- [ ] **Step 4: Run** `pnpm --filter web test`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): collaborators' carets and names on the page`.

---

### Task 4: Presence avatars in the header

**Files:**

- Create: `apps/web/src/editor/PresenceAvatars.tsx`, `apps/web/src/editor/PresenceAvatars.css`
- Modify: `apps/web/src/editor/DocumentScreen.tsx` (before `ShareButton`)
- Test: `apps/web/src/editor/PresenceAvatars.test.tsx`

**Interfaces:**

- Consumes: `PresenceHandle` (`getStates`, `isLive`, `subscribe`), `AvatarStack`. `DocumentScreen` builds `people` from the same `useDocumentCollaborators` read that `usePresencePeople` (Task 3) uses, mapping `principalId → person`, so it isn't read twice.
- Produces: `PresenceAvatars({ presence, ownUserId, people }: { presence: PresenceHandle; ownUserId: Uuid; people: Map<Uuid, AvatarPerson | null> })`.

- [ ] **Step 1: Write failing tests** (a fake handle):
  - `omits every state of this user` (two client IDs of `ownUserId` → nothing rendered).
  - `dedupes by user` (two client IDs of user B → one avatar).
  - `keeps arrival order` (B then C arrive, then B updates its cursor: order stays B, C).
  - `shows Unknown user` for an ID not in `people`.
  - `ignores states without user.id`.
  - `renders nothing while not live`.
  - `labels the stack "Here now: …"`: `AvatarStack` gains an optional `label` prefix prop, defaulting to "Collaborators", and `stackLabel` takes it.
  - `collapses on phones`: below the design system's phone breakpoint it shows one avatar and a count. Use the same breakpoint mechanism other phone tests use (`matchMedia` mock).

- [ ] **Step 2: Run** them. Expected: FAIL.

- [ ] **Step 3: Implement** with `useSyncExternalStore(presence.subscribe, presence.getStates)`. Arrival order is kept in a ref keyed by user ID and reset when `isLive()` turns false.

- [ ] **Step 4: Run** `pnpm --filter web test`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): who's here now in the document header`.

---

### Task 5: End to end

**Files:**

- Modify: `apps/web/e2e/skeleton.e2e.ts`

- [ ] **Step 1: Extend the skeleton test.** After both users are editing, A clicks into the page and types. B sees a `.presence-caret` whose label is A's display name, and B's header has a "Here now: <A's name>" image. A's header shows B. Then A closes the tab, and B's avatar for A is gone within 5 s (3 s hold plus slack).

- [ ] **Step 2: Run** `pnpm test:e2e`. Expected: PASS.

- [ ] **Step 3: Run** the full definition of done: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: PASS.

- [ ] **Step 4: Commit** `test(e2e): cursors and avatars between two people`.

When finishing, report as `CLAUDE.md` asks: what was built, files changed, tests added, the contrast adjustments (if any), the checkpoint's findings, and "no migration".
