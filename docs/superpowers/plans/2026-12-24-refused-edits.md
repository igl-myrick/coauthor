# Losing write access while offline (5.3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Edits the server refuses after a role is lowered leave the document at once, and content edits are kept as a copy the person can save or discard.

**Architecture:** The persistence layer learns to replace one doc's stored content in a transaction, and every attached doc, in any tab, lets go of the old one. The content manager detects a refusal, fetches the server's version into an empty doc, and runs one function that sets the edits aside and swaps. The existing "Not saved" badge, banner and dialog show the result.

**Tech Stack:** TypeScript, Yjs, y-dexie, Dexie, Hocuspocus provider, Tiptap, React, Vitest, Playwright. Nothing new.

**Spec:** `docs/superpowers/specs/2026-12-24-refused-edits-design.md`

## Global Constraints

- Branch `feat/refused-edits`, main checkout. Never commit to `main`; no push without the maintainer. Commit the design and this plan first: `docs: design and plan for refused edits (5.3)`.
- No Postgres migration, dependency or document schema change. One new Dexie block, `version(4)`; never edit versions 1–3.
- Only `packages/editor/src/persistence.ts` imports `y-dexie`.
- UI never writes Dexie directly; it calls `packages/sync` functions.
- ply classes and `--ply-*`/`--co-*` variables only, per `PLY.md`. Touch targets at least 44 px.
- Glossary words: "role", never "permission"; "document", never "file"; "Trash".
- A reset never happens for an outdated app, an owner, a document in Trash, or before this device has the lowered role.
- Exact copy:
  - `Couldn't save your offline changes to this document.`
  - `Couldn't save 1 comment.` / `Couldn't save {n} comments.` / `Couldn't save your changes to comments.`
  - Reason: `Your role was changed to {role}.` Copying off adds ` The owner has turned off copying, so your changes can't be saved as a new document.`
  - Buttons: `Discard`, `Save as a new document`, `Dismiss`
  - Disabled hints: `You need to be online to save this`, `Sign in again to save this`
  - Refused save: `The owner has turned off copying`
  - Discard confirmation: `Discard your changes to "{title}"?` / `This can't be undone.` / `Discard`
  - Sign-out: `You have unsaved changes set aside from this document. Signing out loses them:` (plural: `from these documents`)
- Tests wait for a result, never a length of time (`CLAUDE.md`, "Writing tests that don't fail by chance").
- Done: `pnpm typecheck && pnpm lint && pnpm test`, with local Supabase running.

## Review Focus

1. **Others type without pausing during a reset** — it still finishes, and their words are in the document (Task 5).
2. **Save pressed twice** — one new document (Task 7).
3. **Refused twice** (lowered, raised, lowered again) — both copies are listed, each with its own buttons (Task 7).
4. **Only formatting was refused**, such as bold — it counts as a visible change and is kept (Task 5).
5. **The document has no title** — the dialog and the copy say `Untitled document` (Task 7).

## File structure

| File                                                              | Responsibility                                           |
| ----------------------------------------------------------------- | -------------------------------------------------------- |
| `packages/editor/src/persistence.ts`                              | `replaceContent`, `contentStamp`, noticing a replacement |
| `packages/editor/src/set-aside.ts` (new)                          | Encoding a copy; comparing what is visible               |
| `packages/editor/src/refused-comments.ts` (new)                   | Counting refused comments; settling anchors              |
| `packages/sync/src/refused-edits.ts` (new)                        | The `refusedEdits` table's writes: swap, save, discard   |
| `packages/sync/src/{database,records,documents,at-risk,index}.ts` | `version(4)`, the record type, removal, at-risk          |
| `apps/web/src/content/fetch-server-version.ts` (new)              | The server's version in an empty doc                     |
| `apps/web/src/content/reset-refused.ts` (new)                     | One reset, start to finish                               |
| `apps/web/src/content/content-manager.ts`                         | When to reset; reopening replaced documents              |
| `apps/web/src/editor/{content-session,use-content-lease}.ts`      | Passing a replacement on to the screen                   |
| `apps/web/src/rejected/*`                                         | Words, hook, dialog                                      |
| `apps/web/src/auth/*`, `apps/web/src/sharing/*`                   | Sign-out and Leave warnings                              |

---

### Task 1: Replace a doc's stored content

**Files:**

- Modify: `packages/editor/src/persistence.ts`
- Test: `packages/editor/src/persistence.test.ts`

**Interfaces:**

- Produces:
  - `ContentRow` gains `replacement?: number` (absent means 0; not indexed).
  - `replaceContent(db: ContentDatabase, key: string, doc: Y.Doc): Promise<void>` — joins a surrounding transaction that includes `contentTables(db)`, or makes one.
  - `contentStamp(db: ContentDatabase, key: string): Promise<{ replacement: number; lastOwn: number }>` — `lastOwn` is `WaitingContent.last` for the key, or 0. Joins a surrounding transaction.
  - `PersistenceHandle` gains `readonly replacement: number` (the one it loaded; 0 before) and `onReplaced(listener: () => void): () => void`.

- [ ] **Step 1: Write the failing tests** in a `describe('replacing')`, using the file's `write`, `read`, `wait` and `updateRowsFor`. `server` is a `Y.Doc` whose text `t` is `'server'`; every document starts as `write(id, 'refused')`.

| Test name                                                      | Assertions                                                                                                                                                 |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `replaces the content and leaves the comments`                 | after `replaceContent(db, id, server)`: `read(id)` is `'server'`; `read(id + ':comments')` still has its own text                                          |
| `the replacement is not waiting`                               | `waitingContent(db)` is `[]`; `contentStamp` gives `{ replacement: 1, lastOwn: 0 }`                                                                        |
| `counts up`                                                    | a second replace gives `replacement: 2`                                                                                                                    |
| `rolls back with a surrounding transaction`                    | the transaction throws after the replace; `read(id)` is `'refused'`, `replacement` 0                                                                       |
| `an open doc in this tab hears of it and saves nothing more`   | `onReplaced` called once; then `doc.getText('t').insert(0, 'late')`; `read(id)` is `'server'`                                                              |
| `an open doc in another tab does too`                          | the same, with the replace run through a second `TestDatabase(name)`                                                                                       |
| `an edit made before it was heard of is not kept`              | insert in the same tick as another tab's replace resolves; after `onReplaced`, `vi.waitFor` that `read(id)` is `'server'` and `waitingContent(db)` is `[]` |
| `reopened in the same tab at once, only the replacement shows` | old handle still attached when a new doc attaches after the replace; the new doc's text is `'server'`, and stays so after the old one detaches             |
| `a doc attached after a replacement isn't told of it`          | attach, edit, save: `onReplaced` never called; the edit is stored                                                                                          |

- [ ] **Step 2: Run** `pnpm --filter @coauthor/editor exec vitest run src/persistence.test.ts -t replacing`. Expected: FAIL, `replaceContent` is not exported.

- [ ] **Step 3: Implement.** What the signatures don't decide:
  - `replaceContent`: delete the row (y-dexie deletes its updates with it) and the upload record, `add({ key, replacement: old + 1, doc })`, then set `through` to the key's last update number, so the replacement counts as uploaded.
  - y-dexie can't see a delete and re-add in one transaction (spec §2), so each attach runs its own `liveQuery` on `contents.get(key)` and compares `replacement` with the one it loaded.
  - On a difference: detach with the reason `Content was replaced`, call `stored.destroy()` (this also drops it from y-dexie's cache), then call the listeners. A missing row is still handled by `onStoredDestroy`.
  - Keep a `WeakMap<Y.Doc, number>` from y-dexie's doc to the replacement it was loaded for. In `load`, read `replacement` in the row transaction; if `getOrCreateDocument` returns a doc loaded for another one, destroy it and ask again.
  - Late writes: in the `updateV2` listener beside `markReceived`, remember each update's replacement by its array; the `creating` hook saves it on the row as `r`. On hearing of a replacement, delete the key's rows whose `r` is a number other than the current `replacement`. Rows without `r` (from `add`, or merged) stay.

- [ ] **Step 4: Run** the whole file, then `pnpm --filter @coauthor/editor test`. Expected: PASS, with "reading what is waiting takes no more requests with more documents" unchanged.

- [ ] **Step 5: Commit** `feat(editor): stored content can be replaced, and every open doc lets go of the old`

### Task 2: Copies, visible changes and refused comments

**Files:**

- Create: `packages/editor/src/set-aside.ts`, `packages/editor/src/refused-comments.ts`
- Modify: `packages/editor/src/index.ts`, `packages/editor/src/comments.ts` (exports), `packages/editor/src/comment-threads.ts` (the `Anchor` comment)
- Test: `packages/editor/src/set-aside.test.ts`, `packages/editor/src/refused-comments.test.ts`

**Interfaces:**

- Produces, from `@coauthor/editor`:
  - `encodeCopy(source: Y.Doc): Uint8Array` — `rebuildContent`, encoded with `Y.encodeStateAsUpdate`. Throws if the content holds a node or mark the schema doesn't know.
  - `decodeCopy(copy: Uint8Array): Y.Doc`
  - `looksTheSame(a: Y.Doc, b: Y.Doc): boolean` — the same ProseMirror JSON in `CONTENT_FIELD`.
- Produces, from `@coauthor/editor/comments`:
  - `sameComments(a: Y.Doc, b: Y.Doc): boolean` — the same `readThreads`.
  - `countRefusedComments(local: Y.Doc, server: Y.Doc, userId: string): number` — this user's comments, not deleted, whose ID the server's doc lacks.
  - `settleRefusedAnchors(comments: Y.Doc, local: Y.Doc, server: Y.Doc, userId: string): number` — how many threads it rewrote, in one transaction.

- [ ] **Step 1: Write the failing tests.** `set-aside.test.ts`:
  - `a copy decodes to the same content`: `looksTheSame(decodeCopy(encodeCopy(doc)), doc)` is true.
  - `a copy carries no deleted text`: type `secret`, delete it; `new TextDecoder().decode(encodeCopy(doc))` doesn't contain `secret`.
  - `typed and undone looks the same`; `bold looks different`.
  - `content from a newer app can't be copied`: a doc with an `XmlElement('futureBlock')` makes `encodeCopy` throw.

  `refused-comments.test.ts`, with `device`, `send` and `syncAll` from `./test/comment-devices`. Ben's device starts synced with the server's, edits offline, comments as `'ana'` (the helper's author), and sends **comments only**. Then `settleRefusedAnchors(ben.comments, ben.content, server.content, 'ana')`, and comments are sent again. `shows()` is read on the server's device:

| Test name                                    | Ben offline                                         | `shows()` before → after |
| -------------------------------------------- | --------------------------------------------------- | ------------------------ |
| `text that never arrived is detached`        | types `new words`, comments on them                 | `waiting` → `detached`   |
| `a phrase partly refused keeps the rest`     | types ` more` after `kept`, comments on `kept more` | `waiting` → `kept`       |
| `split text goes back to the original words` | presses Enter inside `one two`, comments on `two`   | `waiting` → `two`        |
| `restyled text does too`                     | makes the paragraph a heading, comments on `one`    | `waiting` → `one`        |

Plus: `another person's thread is left alone` (returns 0), `a thread on text the server has is left alone`, `a thread waiting here too is left alone` (its letters are in neither doc), `an empty server doc changes nothing`, `no more than 500 runs`; and for the count: two new comments, one new and deleted, one edited → `2`.

- [ ] **Step 2: Run** `pnpm --filter @coauthor/editor exec vitest run src/set-aside.test.ts src/refused-comments.test.ts`. Expected: FAIL, modules not found.

- [ ] **Step 3: Implement.** The algorithm for `settleRefusedAnchors`, per thread by `userId`:
  1. Split each run at `Y.getState(server.store, client)` into letters the server has and lacks. Skip the thread if it lacks none, or if `local` lacks any of them too.
  2. For lacking letters, `new TextMoves(local).follow(...)`. For each rank keep one traced letter the server has: the lowest `(client, clock)`.
  3. Put kept and followed letters back in the phrase's order, join consecutive ones, and cut to 500 runs as `anchorFor` does (first and last 250).
  4. If none are left, use `[client, clock, 1]` of the first item in `server.store` whose `content` is a `Y.ContentType`. If there is none, leave the thread.
  5. `threadsMap(comments).get(id).set('anchor', anchor)`. Destroy the `TextMoves`.

  Change "Never rewritten." on `Anchor` to say this function is the one exception (ADR 0006).

- [ ] **Step 4: Run** the same command, then `pnpm --filter @coauthor/editor test`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(editor): copies to set aside, and comments whose text was refused`

### Task 3: The `refusedEdits` table

**Files:**

- Create: `packages/sync/src/refused-edits.ts`
- Modify: `packages/sync/src/{database,records,documents,at-risk,index,testing}.ts`
- Test: `packages/sync/src/refused-edits.test.ts`, `database.test.ts`, `removal.test.ts`, `at-risk.test.ts`

**Interfaces:**

- Consumes: `replaceContent`, `contentStamp` (Task 1).
- Produces:

```ts
export type LoweredRole = 'viewer' | 'commenter';
export type RefusedEdits = {
  id: Uuid;
  documentId: Uuid;
  kind: DocumentKind;
  role: LoweredRole;
  refusedAt: Timestamp;
  /** An encoded copy (`encodeCopy`); null for comments, or when copying is off. */
  copy: Uint8Array | null;
  /** The user's own new comments that were lost. 0 for content. */
  comments: number;
};

/** The user's role when it can't write `kind` and the document is live; else null. */
export function loweredRole(
  db: LocalDatabase,
  userId: Uuid,
  documentId: Uuid,
  kind: DocumentKind,
): Promise<LoweredRole | null>;

/** Swaps in the server's version and records what was refused, in one transaction. */
export function resetToServer(
  db: LocalDatabase,
  reset: {
    userId: Uuid;
    documentId: Uuid;
    kind: DocumentKind;
    server: Y.Doc;
    /** `contentStamp` from before the refused edits were read. */
    since: { replacement: number; lastOwn: number };
    /** Null when nothing visible was lost: no record. */
    refused: { copy: Uint8Array; comments: 0 } | { copy: null; comments: number } | null;
  },
): Promise<boolean>; // false, writing nothing, if anything no longer holds

/** Creates the copy as a document and deletes the record. Null if the record is gone. */
export function saveSetAside(
  db: LocalDatabase,
  id: Uuid,
  input: { title: string; content: Y.Doc },
): Promise<Uuid | null>;
/** Forgets these records. IDs already gone are ignored. */
export function discardSetAside(db: LocalDatabase, ids: readonly Uuid[]): Promise<void>;
```

- `LocalDatabase.refusedEdits: Table<RefusedEdits, Uuid>`, from `version(4).stores({ refusedEdits: 'id, documentId' })`.
- `DocumentAtRisk` gains `setAside: boolean` (a kept copy) and `unsent: boolean` (anything else at risk).

- [ ] **Step 1: Write the failing tests.**
  - `loweredRole`: viewer → `'viewer'` for both kinds; commenter → `'commenter'` for content, null for comments; editor and owner → null; revoked grant, `deletedAt` set, or no row → null.
  - `resetToServer`, after `writeContent(db, id)`: returns true, one record with `role`, `kind` and `copy`, and `waitingContent(db)` is `[]`; `refused: null` writes no record; `allowCopies: false` stores `copy: null`; returns false and changes nothing when the role is raised, the user is another, the document is in Trash, or `since` is out of date in either field.
  - `saveSetAside`: creates one pending document with the title, content and a `document.create` entry, and no record is left; a second call gives null and no second document; if creating throws, the record stays.
  - `removal.test.ts`: `removeDocumentLocally` deletes the document's records and no others.
  - `database.test.ts`: a version 3 database with content upgrades; content, its upload record and `rejectedChanges` are intact.
  - `at-risk.test.ts`: a kept copy → `{ setAside: true, unsent: false }`; a record without a copy isn't at risk; a copy and a waiting edit → both true; `clearLocalData` refuses a kept copy missing from `discard`, and clears the table when allowed.

- [ ] **Step 2: Run** `pnpm --filter @coauthor/sync test`. Expected: FAIL in the new tests only.

- [ ] **Step 3: Implement.** Add `refusedEdits` to `removalTables` and to `removeDocumentLocally`. `resetToServer` reads `allowCopies` inside its transaction. `documentsAtRisk` adds `db.refusedEdits` to its tables and reads it whole. Add `seedRefusedEdits(db, documentId, overrides)` to `testing.ts`, and update tests that match whole `DocumentAtRisk` objects.

- [ ] **Step 4: Run** `pnpm --filter @coauthor/sync test && pnpm typecheck`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(sync): refused edits are set aside in a table of their own`

### Task 4: One reset, start to finish

**Files:**

- Create: `apps/web/src/content/fetch-server-version.ts`, `apps/web/src/content/reset-refused.ts`
- Modify: `apps/web/src/content/server-answer.ts` (export `hasIntegrated`), `apps/web/src/editor/content-session.ts`
- Test: `apps/web/src/content/reset-refused.test.ts`, `apps/web/src/content/fetch-server-version.live.test.ts`

**Interfaces:**

- Consumes: Tasks 1–3; `createContentConnection`.
- Produces:

```ts
/** The server's version of a doc, over a read-only connection of its own, or null if it couldn't be had. */
export function fetchServerVersion(options: {
  documentId: Uuid;
  kind: DocumentKind;
  socket: HocuspocusProviderWebsocket;
  getToken: () => Promise<string | null>;
  onOutdated: (serverVersion: number) => void;
  timeoutMs?: number; // default 60_000
}): Promise<Y.Doc | null>;

/** `not-now`: nothing is refused, or something doesn't hold yet. `failed`: try again later. */
export type ResetOutcome = 'reset' | 'not-now' | 'failed';
export function resetRefused(options: {
  db: LocalDatabase;
  userId: Uuid;
  documentId: Uuid;
  kind: DocumentKind;
  session: ContentSession;
  /** The comments to settle, for a content reset by someone who may still comment; else null. */
  comments: Y.Doc | null;
  isOutdated: () => boolean;
  fetchServer: () => Promise<Y.Doc | null>;
  locks?: Pick<LockManager, 'request'> | undefined;
}): Promise<ResetOutcome>; // never rejects
```

- `ContentSession` gains `readonly replacement: number` and `onReplaced(listener): () => void`, passed through from the handle.

- [ ] **Step 1: Write the failing tests.**

  `fetch-server-version.live.test.ts` (server set up as in `content-manager.live.test.ts`): a viewer gets the content, comments work too, and nobody sees presence; null when the role can write, when access is refused, when the socket drops first, and when `timeoutMs` passes; the connection is closed in every case.

  `reset-refused.test.ts` (`fake-indexeddb`, `fetchServer` a stub):

| Test name                                   | Expected                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `sets content edits aside and resets`       | `'reset'`; stored content is the server's; the record's decoded copy holds the refused words **and** the server's |
| `typed and undone leaves no notice`         | `'reset'`; no record                                                                                              |
| `bold alone is kept`                        | `'reset'`; a record                                                                                               |
| `refused comments are counted`              | `kind: 'comments'`, `comments: 2`, `copy: null`                                                                   |
| `an outdated app never resets`              | `'not-now'`; `fetchServer` not called                                                                             |
| `outdated learned during the fetch`         | `'not-now'`; nothing changed                                                                                      |
| `a role that can still write never resets`  | `'not-now'`                                                                                                       |
| `nothing the server lacks`                  | `'not-now'`; nothing changed                                                                                      |
| `no server version`, `a failed write`       | `'failed'`; content unchanged, no record                                                                          |
| `content this app can't read`               | `'not-now'`; content unchanged                                                                                    |
| `an edit saved during the fetch`            | `'failed'`; that edit is still stored                                                                             |
| `two at once`                               | two sessions on two databases of one name: one record, one replacement                                            |
| `threads on refused text are settled first` | the anchor in `comments` changed; with `comments: null` it didn't                                                 |

- [ ] **Step 2: Run** `pnpm --filter @coauthor/web exec vitest run src/content/reset-refused.test.ts src/content/fetch-server-version.live.test.ts`. Expected: FAIL, modules not found.

- [ ] **Step 3: Implement.** Order in `resetRefused`, under the exclusive lock `coauthor-reset:{db.name}:{documentId}:{kind}` (without Web Locks, run anyway: `since` still allows only one):
  1. `loweredRole`, and for content `!isOutdated()`; else `not-now`.
  2. `since = contentStamp(...)`; if `since.replacement !== session.replacement`, another tab did it: `not-now`.
  3. Freeze the local doc: apply `Y.encodeStateAsUpdate(session.doc)` to a new doc.
  4. `fetchServer()`; null → `failed`. Check `isOutdated()` again for content.
  5. `hasIntegrated(Y.snapshot(server), frozen)` → `not-now`.
  6. `merged` = server's version plus frozen. Compare `merged` with the server's, not `frozen`: others may have typed since. The copy is `encodeCopy(merged)`; if it throws, `not-now`.
  7. For content with `comments`, `settleRefusedAnchors(comments, merged, server, userId)`.
  8. `resetToServer`; false or a throw → `failed`, logged once with `console.warn`.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): reset a doc to the server's version, keeping what was refused`

### Task 5: The content manager resets by itself

**Files:**

- Modify: `apps/web/src/content/content-manager.ts`, `apps/web/src/content/background-upload.ts` (comments only, if the outcome needs none), `apps/web/src/editor/use-content-lease.ts`, `apps/web/src/editor/DocumentScreen.tsx`, `apps/web/src/test/fake-content.ts`
- Test: `apps/web/src/content/content-manager.live.test.ts`, `background-upload.test.ts`, `apps/web/src/editor/use-content-lease.test.tsx`, `DocumentScreen.test.tsx`

**Interfaces:**

- Consumes: `resetRefused`, `fetchServerVersion`, `loweredRole`, `ContentSession.onReplaced`.
- Produces: `ContentLease.onReplaced(listener: () => void): () => void`, called once, after the entry has closed because either doc was replaced. The fake manager gains `replace(documentId: Uuid): void`.

- [ ] **Step 1: Write the failing live tests**, using `openLive`, `until`, `setGrantRole`, `serverText`, and rows seeded in the device's own database. "Offline edits" are made while the manager is paused.
  - `an open document resets when the role is lowered to viewer`, and `to commenter`: `onReplaced` fires; acquired again, the text is the server's; one record.
  - `a commenter made viewer loses only the comments`: the content is untouched; the record is for comments.
  - `nothing resets until this device has the role`: with the local grant still `editor`, wait for the read-only answer, then assert the content still holds the edit; put the lowered grant in Dexie; the reset follows.
  - `demoted while connected, reopened offline`: a new manager on the same database, edits while paused, resumed → reset.
  - `raised after a reset, nothing lands`: raise the role; `serverText` never had the refused words.
  - `an owner's document in Trash is left alone`; `an outdated app is left alone` (`schemaVersion: 0`, with an outdated store made with `schemaVersion: 0` too; `managerFor` needs an option for it, as its own store is never outdated).
  - `it finishes while someone else types without pausing`: their latest words are in the reopened doc.
  - `losing the connection during the fetch changes nothing`, and it resets after reconnecting.
  - `another tab reopens too`: two managers on two databases of one name; both leases hear `onReplaced`; one record.
  - `a background upload resets a closed document`: afterwards `waitingContent(db)` is `[]` and there is one record.
  - `a background reset that failed is tried in the next round`: the outcome is `interrupted`, so `background-upload.ts` remembers no refusal.
  - `a comment on refused text shows as detached to the owner`.

  React tests: after `replace`, `useContentLease` gives `loading`, then `loaded` with another doc, and never the destroyed one; in `DocumentScreen`, focus in the page moves to `.document-body`, and focus in the title field stays there.

- [ ] **Step 2: Run** `pnpm --filter @coauthor/web exec vitest run src/content/content-manager.live.test.ts src/editor/use-content-lease.test.tsx`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - A channel **may be refused** while `connected`, `readOnly`, `synced` and `!serverHasAll()`. When that becomes true, watch `loweredRole` with a Dexie `liveQuery`, and run `resetRefused` each time it gives a role. Stop when it is no longer true, or the entry closes. A reconnect starts the watch again, which is the retry.
  - One reset at a time per entry, content first. The reopened entry finds refused comments itself.
  - `comments` is the entry's comments doc when its connection is `connected` and not read-only, else null.
  - `session.onReplaced` on either doc: copy the lease listeners, `closeEntry`, then call them. An entry with no lease just closes.
  - Background holds: when both docs are finished and one may be refused, run the reset before resolving. `failed` → `interrupted`; `reset` or `not-now` → `finished`, with `refused` as today. Set the outcome before the replacement closes the entry.
  - `useContentLease`: on `onReplaced`, clear what is settled and acquire again (a counter in the effect's dependencies).

- [ ] **Step 4: Run** `pnpm --filter @coauthor/web test`. Expected: PASS. The existing `a commenter's comment uploads beside a refused content edit` has no local grant, so it must still pass unchanged.

- [ ] **Step 5: Commit** `feat(web): documents reset by themselves when the server refuses their edits`

### Task 6: Sign-out and Leave warn

**Files:**

- Modify: `apps/web/src/auth/SignOutDialog.tsx`, `apps/web/src/auth/wait-for-uploads.ts`, `apps/web/src/sharing/OpenShareDialog.tsx`
- Test: `apps/web/src/auth/SignOutDialog.test.tsx`, `wait-for-uploads.test.ts`, `apps/web/src/sharing/ManageCollaborators.test.tsx`

**Interfaces:**

- Consumes: `DocumentAtRisk.setAside`, `.unsent`; `db.refusedEdits`.

- [ ] **Step 1: Write the failing tests.**
  - The dialog lists a `setAside` document under its own line, singular and plural; one that is also `unsent` is in both lists; one that is only `setAside` isn't under "may not have uploaded".
  - `waitForUploads` returns at once, without `onWaiting`, when every document is only `setAside`.
  - Leaving as a viewer, synced, with a kept copy shows `You have changes set aside from this document. If you leave now, they will be lost.`; with a record without a copy, or none, it doesn't.

- [ ] **Step 2: Run** `pnpm --filter @coauthor/web exec vitest run src/auth src/sharing`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `canHelp` needs a document that is `unsent` and not `rejected`. The Leave line is a second `share-dialog-note` in the danger tone, beside the existing one, read with `useKeyedLiveQuery`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): signing out and leaving warn about changes set aside`

### Task 7: Saying so, saving and discarding

**Files:**

- Create: `apps/web/src/rejected/SetAsideItem.tsx`, `apps/web/src/rejected/save-set-aside.ts`
- Modify: `apps/web/src/rejected/{use-rejected-changes.ts,NotSavedDialog.tsx,NotSavedDialog.css}`, `apps/web/src/documents/{document-list.ts,DocumentListPage.tsx}`, `apps/web/src/editor/{DocumentScreen.tsx,make-copy.ts}`
- Test: `apps/web/src/rejected/{NotSavedDialog.test.tsx,save-set-aside.test.ts,use-rejected-changes.test.tsx}`, `apps/web/src/documents/document-list.test.ts`

**Interfaces:**

- Consumes: `saveSetAside`, `discardSetAside`, `decodeCopy`, `copyTitle`, `CopyRefusedError`.
- Produces:
  - `authorizeCopy(supabase: SupabaseClient, sourceId: Uuid): Promise<void>` in `make-copy.ts`, taken out of `makeCopy`; throws `CopyRefusedError` or the call's error.
  - `saveAsNewDocument(options: { db: LocalDatabase; supabase: SupabaseClient; edits: RefusedEdits; title: string }): Promise<Uuid | null>`
  - `useRefusedEdits(db: LocalDatabase, documentId: Uuid): RefusedEdits[] | undefined`, oldest first.
  - `NotSavedDialog` gains `supabase: SupabaseClient` and `onSaved: (copyId: Uuid) => void`.

- [ ] **Step 1: Write the failing tests.**
  - `document-list` and `useNotSaved`: a document with only refused edits is `'changes'`; with a rejected create it is still `'create'`.
  - The dialog, against the spec's §5 sketch and the exact copy above: a kept copy; copying off; 1, 2 and 0 comments; a copy beside a rejected rename (Dismiss clears the rename and leaves the copy); no Dismiss when only copies are listed; two copies, each with its own buttons; an untitled document.
  - Saving: calls `authorize_copy` first, creates `Copy of {title}`, calls `onSaved`; pressed twice makes one document; offline and signed out it is disabled with its hint (`aria-describedby`); refused shows `The owner has turned off copying` as an alert and keeps the copy; any other failure shows `Couldn't save this. Check your connection and try again.` and keeps it.
  - Discard asks first; Cancel keeps the copy; confirming removes it and announces `Discarded`; the dialog closes when nothing is left, with focus as for Dismiss today.

- [ ] **Step 2: Run** `pnpm --filter @coauthor/web exec vitest run src/rejected src/documents`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Dismiss clears `rejectedChanges` and refused edits without a copy, only those shown. `settled` in the dialog also needs no refused edits. `SetAsideItem` owns its buttons, busy state and problem. Both pages navigate to the new document in `onSaved`. The banner needs no change: `'changes'` already shows it.
- [ ] **Step 4: Run** the same command, then look at the dialog in the browser at desktop and phone width, in both themes. Expected: PASS; buttons wrap without overflow on a phone.
- [ ] **Step 5: Commit** `feat(web): changes the server refused can be saved as a new document`

### Task 8: End to end, and the documents

**Files:**

- Create: `apps/web/e2e/refused-edits.e2e.ts`
- Modify: `apps/web/playwright.config.ts` (add the file to the `chromium` project's `testMatch`)
- Modify: the documents under the spec's "Changes to other documents": the architecture spec (§2, §5), ADR 0006 (an "Amended 2026-12-24 (maintainer)" line and decision 2), the comments design, `CLAUDE.md` (the interface list: `replaceContent`, `contentStamp`; where set-aside copies are stored), design system §5, slice plan (5.3 done and linked, new row 5.3a), `GLOSSARY.md`, and pointers in the rejected changes, background upload, sign-out and managing collaborators designs

- [ ] **Step 1: Write the browser tests** with `offlineSwitch`, `shareWith` and `setLocalGrant`:
  - `an editor made viewer while offline`: Ben types offline, Ana makes him a viewer, he comes back. His page shows Ana's text without his, and the banner. Details → `Save as a new document` opens `Copy of {title}` with both. Ana makes him an editor again: his words never appear for her.
  - `with copying off`: the notice says so and there is no save button. Dismiss removes the badge.
  - `a closed document`: Ben closes it before coming back; `Not saved` appears on its row.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web exec playwright test refused-edits access-changes background-upload rejected-changes sign-out comments`. Expected: PASS.
- [ ] **Step 3: Run the new file 10 times alongside others:** `pnpm --filter @coauthor/web exec playwright test refused-edits background-upload --repeat-each=10`. Expected: every run passes. A failure is a possible bug: find the cause.
- [ ] **Step 4: Update the documents.**
- [ ] **Step 5: Run** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: PASS.
- [ ] **Step 6: Commit** `test(web): refused edits end to end; docs: 5.3 outcome`
