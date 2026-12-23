# Presence and cursors (tasks 4.1a and 4.1b)

Status: approved by the maintainer · 2026-12-11

Slice plan task 4.1, "Presence and cursors", split in two (maintainer, 2026-12-11): **4.1a**, the server's presence check, then **4.1b**, cursors and avatars in the web app. Both are designed here; each gets its own plan, worktree and branch. Terms follow `GLOSSARY.md`.

Decisions marked **(call)** were made by this document's author, not the maintainer; flag any you want changed.

## Intent

Milestone 4 is done when every online capability in spec §2 works in the UI. Two people can already edit one document together (milestone 2), but neither can see the other: edits appear with no sign of who made them or where the other person is working. This task shows who else has the document open now (avatars in the header) and where each of them is (a caret and selection on the page, labelled with their name, in their color).

Presence travels over Yjs awareness, which Hocuspocus relays between clients (`CLAUDE.md`, data ownership). Awareness is written by each client about itself, so on its own a client can claim to be anyone. **The server decides who a presence state belongs to** (maintainer, 2026-12-11, option B): a collaborator can never show a caret or avatar under someone else's name.

## Goals

**4.1a (server):**

1. Every presence state the server relays carries the user ID of the connection that sent it, set by the server from `context.userId` (`onAuthenticate`). Whatever the client wrote there is replaced.
2. A presence state keeps only the fields the app uses; anything else is dropped before peers see it.
3. A connection cannot change or remove presence that belongs to another connection.
4. Read-only connections (viewers, commenters, outdated apps) keep their presence: they are in the document too. In 4.1 that presence is an avatar only (see 4.1b).

**4.1b (web):**

5. The page shows each other person's caret and selection, with a name label, in their color. A person's own other tabs and devices get none, as they get no avatar **(maintainer, 2026-12-22)**; everyone else sees a caret for each.
6. The header shows an avatar for each other person with the document open, once per person however many tabs or devices they use. On phones it is one avatar with a count (design system §4.5).
7. Presence survives reconnects: after a dropped and recreated connection, this user's presence and other people's cursors are back within about two seconds, and a short drop doesn't make anyone's avatar flicker out and back **(call, after the builder check: on the wire every recreated provider is a new server connection, which Hocuspocus announces as leaving, so "no flicker" is met on the client, by a grace period, not on the wire)**.
8. Names come from the profiles on this device, by the server-set user ID; a profile the device doesn't have shows as "Unknown user" (spec §4.2).
9. Caret labels meet 4.5:1 contrast in both themes (design system §6, "Presence colors").

## Non-goals

- Presence on the comments `Y.Doc` (4.10). The server drops presence on it for now (see 4.1a).
- Presence anywhere outside an open document (the document list, "who viewed this").
- Following another user's cursor, or jumping to it from their avatar.
- Typing indicators, idle or away states.
- Carets for viewers and commenters (4.10, maintainer 2026-12-11).
- Re-checking access while connected (4.3). A revoked user's presence leaves with their connection when 4.3 disconnects them; Hocuspocus removes a closed connection's presence.

## Anti-goals

- Trusting anything identifying in a client's presence state: names, avatars, colors or IDs written by the client.
- Putting a person's name, email or avatar URL into awareness. Names come only from Dexie, which already holds exactly the profiles this user may see (spec §4.10, `profile_visibility`); awareness would show them to anyone connected, bypassing that rule.
- Copying presence into Zustand, Dexie or TanStack Query. Awareness is its owner (`CLAUDE.md`, data ownership); components subscribe to it.
- A presence change that forces the editor to rebuild, or that writes to the content `Y.Doc`.

## Constraints

- **Installed versions.** `@hocuspocus/server` and `@hocuspocus/provider` 4.9.0, Tiptap 3.35.1, `@tiptap/y-tiptap` 3.3.1, `yjs` 13.6.33, `y-protocols` 1.0.7. Changing any needs approval.
- **Hocuspocus 4.9's `beforeHandleAwareness` hook** decodes each incoming awareness update into a map of `clientId → state` and a set of `removedClients`, passes both with the connection's `context`, and re-encodes whatever the hooks leave (`MessageReceiver.ts`). A hook may change, delete or add entries, drop removals, or throw to reject the update.
- **Hocuspocus tracks which connection owns each awareness client ID** (`Document.awarenessClientConnections`, private) and removes a connection's clients when it closes. But a state sent for an existing client ID by a different connection moves the client ID to that connection (`Document.handleAwarenessUpdate`), so ownership alone doesn't stop one connection overwriting another's presence. `Document.getClients(connection)` is public.
- **The client recreates its provider** on every refusal, retry and pause (`apps/web/src/content/content-connection.ts`), and each `HocuspocusProvider` creates its own `Awareness` unless given one. `sessionAwareness: true` is set and stays (editor live design).
- **The content `Y.Doc` and the comments `Y.Doc`** are separate Hocuspocus documents (`doc:{id}` and `doc:{id}:comments`, spec §7); the server's `context.kind` says which.
- **`@tiptap/y-tiptap`'s `yCursorPlugin(awareness, options)`** takes an `Awareness` directly, writes the local selection to the `cursor` field, and draws every other state that has `cursor`, passing `state.user` (with defaults filled in) to `cursorBuilder` and `selectionBuilder`.
- **The design system** (§6): presence cursors use Tiptap's cursor rendering, styled with avatar colors; the header holds presence avatars before the Share button (share dialog design); one of the eight preset colors per person, from `avatarColor(id)` (`apps/web/src/people/avatar-color.ts`).
- **`HocuspocusProvider.destroy()` destroys its `Awareness`**, a given one included (`awareness.destroy()` clears the local state, every observer and the renewal timer), and `content-connection.ts` destroys the provider on every refusal, retry and pause. Every provider's `Awareness` uses `doc.clientID`, so all of an entry's providers share one awareness client ID; what a fresh `Awareness` loses is the clock, which restarts below the server's, so the server ignores its states until the clock catches up. The provider's `onClose` also removes remote states without bumping clocks, so the server's resend can be ignored for up to the 15-second renewal. (Found by the builder check in the installed 4.9.0 source.)
- **`yCursorPlugin` publishes a cursor only while the editor has focus**, and a non-editable editor can't take focus. It also writes a `lastSelection` field beside `cursor`.
- One component per task (`CLAUDE.md`): 4.1a touches `apps/server` and the shared presence type in `packages/shared`; 4.1b only `apps/web` and `packages/editor`.

## Approaches

**Who decides a presence state's identity** (maintainer, 2026-12-11):

|            | Approach                                                               | Trade-off                                                                            |
| ---------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Rejected   | **A. Trust the client.** Each client writes its own user ID; web only. | One task, but anyone with access can show a caret under another collaborator's name. |
| **Chosen** | **B. The server checks.**                                              | Clients can't impersonate one another. Adds a server task.                           |

**How the server checks** (author's recommendation; maintainer chose the split, 2026-12-11):

|            | Approach                                                                                                                                          | Trade-off                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Chosen** | **Stamp.** The hook writes `context.userId` into every state, keeps only known fields, and refuses changes to client IDs another connection owns. | The client never states who it is; nothing on the client can get it wrong.                                                  |
| Rejected   | **Reject mismatches.** The client writes its ID; the hook drops states whose ID differs.                                                          | Same safety, but a client bug becomes silently missing presence, and the field filter and ownership guard are still needed. |
| Rejected   | **Server-held presence.** The server keeps each connection's presence itself.                                                                     | Works against how Hocuspocus relays awareness; much more code.                                                              |

**Where the server check lives** (maintainer, 2026-12-11): its own task, **4.1a**, before the web task, **4.1b**, so presence is never live on the hosted instance without the check. Folding it into 4.3 was rejected: 4.3 is about Postgres notifications and access re-checks, and shares no code or tests with this hook. A later task (4.13) was rejected so the check is in place from the start.

**How the editor draws cursors** **(call)**:

|            | Approach                                                                                                                             | Trade-off                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| **Chosen** | **`yCursorPlugin` from `@tiptap/y-tiptap`**, already a dependency of `packages/editor`, wrapped in a small extension there.          | No new dependency; takes the `Awareness` directly, so it needs no provider.                                                 |
| Rejected   | **`@tiptap/extension-collaboration-caret`** (Tiptap 3's name for the "collaboration cursor" extension the slice plan lists for 4.1). | A new dependency that wraps the same plugin, and wants a provider object, which the content manager recreates on reconnect. |

The slice plan's dependency line for 4.1 changes accordingly: 4.1 adds no dependency. If the maintainer prefers the Tiptap extension, 4.1b asks to install `@tiptap/extension-collaboration-caret` 3.35.1 and passes it a stand-in `{ awareness }` object.

## 4.1a: the server's presence check

`apps/server` only. A `beforeHandleAwareness` hook in the server's configuration (`apps/server/src/server.ts`), with its logic in its own module.

**The presence state** both tasks agree on **(call)**:

```ts
type PresenceState = {
  user: { id: Uuid }; // always set by the server
  cursor: {
    // written by yCursorPlugin
    anchor: RelativePositionJSON;
    head: RelativePositionJSON;
  } | null; // always present: the server sends null when there is none
};
```

Corrected after 4.1a's review (maintainer, 2026-12-11): an earlier version showed `cursor?:` as optional, but the server always sends the field. Clients treat a missing `cursor` and `null` the same.

The type lives in `packages/shared`, used by both apps, and 4.1a adds it **(call)**. It is not part of the content schema and changes no `CONTENT_SCHEMA_VERSION`. The `lastSelection` field `yCursorPlugin` writes is dropped: nothing reads it remotely, and 4.10's anchors live in the comments `Y.Doc`, not in presence **(call)**.

**For each incoming update, on a connection with a `context`:**

1. **Comments document** (`context.kind === 'comments'`): drop every state and every removal. Presence there has no use until 4.10, which can change this rule **(call)**.
2. **Each state** (`clientId → state`):
   - If the client ID belongs to a connection of a **different user** on this document, drop the state.
   - Otherwise replace it with `{ user: { id: context.userId }, cursor }`, where `cursor` is kept only if it has the shape above; anything else becomes `null`. Every other field is dropped.
3. **Each removal:** drop it if the client ID belongs to a connection of a different user.

**Why per user, not per connection** **(call, after the builder check):** every provider a device creates for a document reuses `doc.clientID`. When a client reconnects before the server notices its old socket died, the stale connection still owns the client ID, and a per-connection rule would hide the user's real presence until the stale one times out. Letting the same user take their own client ID over is what Hocuspocus does for this case; the stamp means a takeover can never show anyone else's name.

An update with no `context` (server code, `DirectConnection`) passes unchanged. The hook never throws for bad content; it cleans it, so one bad field doesn't cost a client its presence **(call)**.

**Who owns a client ID:** the connection that `Document.getClients(connection)` lists it under. A client ID nobody owns yet is free to take. The builder confirms against Hocuspocus 4.9's source that this is the set the hook should read, and that ownership is recorded after the hook runs, so a first state takes ownership.

**Size:** a `cursor` whose anchor or head serializes to more than 1 KB is treated as malformed **(call)**; relative positions are a few dozen bytes.

**Tests** (Vitest, in-process Hocuspocus server, as in the existing server tests), each with two or three real providers:

- A state with someone else's `user.id`, a `name`, and extra fields arrives at a peer as `{ user: { id: <sender> }, cursor }`.
- A connection writing a state, or a removal, for another user's client ID changes nothing a peer sees.
- A second connection of the same user, using the same client ID while the first is still open (a reconnect before the old socket is noticed), takes the client ID over and its presence reaches peers.
- A read-only connection's presence reaches peers.
- Presence on the comments document reaches no one.
- A malformed `cursor` arrives as `null`; the rest of the state still arrives.
- Closing a connection removes its presence for peers (Hocuspocus behaviour, pinned by a test so 4.3 can rely on it).

## 4.1b: cursors and avatars in the web app

`apps/web` and `packages/editor`.

**A stable presence handle per open document.** The editor and the header need one thing to bind to for as long as the document is open, but the provider, and with it its `Awareness`, is destroyed and recreated on every refusal, retry and pause (Constraints). So the content manager gives each entry a **presence handle** that outlives its providers, and the lease exposes it (`lease.presence`). The handle offers what the cursor plugin and `PresenceAvatars` need: the current `Awareness` (or none while not connected) and a way to subscribe to it changing. It sets the local state to `null` when the entry is released, so other people see this user leave **(call)**.

How the handle survives a provider's teardown is **the first step of 4.1b, proven against the real server before anything else is built** (the pattern 2.3b used for `sessionAwareness`) **(call)**. Candidates, in order of preference:

1. **A new `Awareness` per provider, the cursor plugin rebound.** When the handle's awareness changes, the cursor extension swaps its `yCursorPlugin` for one bound to the new awareness (`editor.unregisterPlugin` / `registerPlugin`), which redraws decorations without rebuilding the editor. The new awareness's clock is raised above the old one's before it publishes, so the server doesn't ignore it.
2. **One `Awareness` kept by the handle, handed to each provider, the teardown done without `destroy()`.** Needs the provider's internals (detaching and unregistering listeners by hand); used only if the first fails.

Each candidate also needs a test that, after a socket drop, other people's cursors come back within about two seconds, not after the 15-second renewal (Constraints); if neither meets that, the builder stops and reports.

**A presence client ID taken during a reconnect** (left from 4.1a's review). Once a connection closes, its client ID is free, so in a reconnect's gap another collaborator can take this user's `doc.clientID` and hide their presence for as long as they stay connected. They can't appear under this user's name, because the server stamps it. **The build stops after the reconnect proof, and the maintainer picks the fix then** (maintainer, 2026-12-11). **Chosen (maintainer, 2026-12-11, after the proof): on the client.** When a state from the server arrives under this device's own presence client ID, the handle moves to a fresh client ID, publishes there, and keeps it for every later provider. The cursor plugin's `awarenessStateFilter` treats the current ID as this user's own. Such a state can only be someone else's: the server relays a client's own state back only at the clock the client already holds, which Yjs ignores. The reconnect proof showed that a reconnecting client receives its taken client ID, stamped with the taker's user ID. "Move when not echoed" was dropped, because nothing observable is echoed. The server instead holding a released client ID for its last user for a grace period is the fallback, used only if the proof shows the client-side fix can't work. That is an `apps/server` change, outside this task's files, so it needs notice first.

**The grace period** (goal 7): `PresenceAvatars` and the cursors keep a person who disappears for 3 seconds before removing them, and drop the hold if they come back **(call)**.

**The local state.** The client writes no `user` field: the server sets it. `yCursorPlugin` writes `cursor`. The client's own view of its local state never has a `user`, which nothing reads.

**The cursor extension** (`packages/editor`): `presenceCursors({ awareness, describe })`, a Tiptap extension wrapping `yCursorPlugin`, where `describe(userId) → { name, color } ` is supplied by the app. `editorExtensions(doc, awareness?)` adds it when given an awareness **(call)**. It adds no node, mark or attribute: no schema change.

- `cursorBuilder` and `selectionBuilder` read `user.id`, call `describe`, and render a caret with a name label and a translucent selection. States without a valid `user.id` are not drawn **(call)**.
- Colors are CSS custom properties per preset (`var(--co-presence-<name>)` or the existing preset variables, whichever the builder finds meets contrast), never hex, so both themes work. `yCursorPlugin` expects `#rrggbb` for its default builders only; ours don't use that field.
- When `describe`'s answers change (a profile arrives by pull), the app asks the plugin to redraw. The builder finds the plugin's refresh path (a transaction with the plugin's key meta, or an awareness change).

**Names and colors** (`apps/web`): a live map from user ID to person, built from the document's collaborators already read from Dexie (`apps/web/src/sharing/collaborators.ts`, `personFor`), with `avatarColor(id)` for the color. A user ID not in the map shows as "Unknown user" in gray **(call)**. A newly added collaborator may show as "Unknown user" until the next pull brings their profile; accepted **(call)**.

**Contrast.** The label is the person's color with text that meets 4.5:1 on it, in both themes; the builder picks per preset (dark or light text) and adds a test that checks every preset in both themes, as 1.10's theme tests do. If a preset can't meet it, the builder adjusts only the label shade (design system §10 allows small adjustments) and lists it.

**Presence avatars** (`apps/web`, a `PresenceAvatars` component): subscribes to the awareness, collects the user IDs of every state except this user's own, deduplicates by user ID, and renders the existing `AvatarStack` with the label "Here now: …" **(call)**. Order: the order people arrived, so avatars don't jump **(call)**. Placed in the document header before the Share button. On phones: one avatar and a count. Nothing renders when nobody else is here, or while not connected (stale presence would mislead) **(call)**.

**Read-only editors** draw other people's cursors, and their own user shows as an avatar, but they publish no caret (maintainer, 2026-12-11): a non-editable editor can't take focus, and `yCursorPlugin` publishes only with focus. Making the read-only editor focusable comes with 4.10, where commenters need to select text; carets for read-only users arrive then.

**Tests:**

- `packages/editor`: the extension draws a caret and label for a remote state with a `user.id`, draws nothing for a state without one, and adds no node, mark or attribute (the schema test stays as it is).
- `apps/web` against the real server (as `content-manager.live.test.ts`): presence comes back after a refusal-then-resume, an `unavailable` retry, and a socket drop, each within about two seconds, with the editor not rebuilt.
- `apps/web` (Vitest + React Testing Library): the presence handle survives a recreated provider; the grace period; releasing an entry clears the local state; `PresenceAvatars` dedupes by user, omits self, keeps arrival order, shows "Unknown user", and collapses on phones; the contrast test.
- Two `Y.Doc`s with two awareness instances (the convergence layer `CLAUDE.md` asks for Yjs behaviour): cursors drawn at the right positions after updates applied in different orders.
- Playwright (`CLAUDE.md`: user-visible multi-user flow): extend the 2.5 skeleton test so user B sees user A's caret with A's name, and A's avatar in the header.

## Changes to other documents

Made in the 4.1a branch with this design:

- **Slice plan §4, milestone 4:** 4.1 becomes 4.1a (server presence check [feat]) and 4.1b (cursors and avatars [feat], after 4.1a).
- **Slice plan §5:** "4.1: Tiptap collaboration cursor extension" becomes "4.1: none (`yCursorPlugin` from `@tiptap/y-tiptap`, already installed)", unless the maintainer prefers the extension.

## Left to the builder

- File and module names; how the hook's logic is split for testing.
- The caret's exact look (width, label shape, when the label hides), within the design system.
- The shade adjustments for contrast, listed in the PR.
- How `PresenceAvatars` subscribes (`useSyncExternalStore` over the awareness is expected).
