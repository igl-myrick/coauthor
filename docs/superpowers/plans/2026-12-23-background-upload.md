# Background Content Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Changes made offline to a closed document upload by themselves, the device knows which documents still have changes waiting, and "Saved" never shows before the server has everything.

**Architecture:** Content persistence records, per content key, the last saved update row the server has. The content connection learns what the server has from the server's own sync answers, and corrects `synced` with them. A background uploader in one tab asks the content manager to open waiting documents, invisibly, until they are in.

**Tech Stack:** Yjs 13.6.33, y-dexie 4.4.0, Dexie 4.4.7, `@hocuspocus/provider` 4.9.0, Web Locks, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-23-background-upload-design.md`

## Global Constraints

- Branch: `feat/background-upload`. No new dependency, no Postgres migration, no document schema change. Never touch `production`.
- Only `packages/editor/src/persistence.ts` imports `y-dexie`.
- Never edit an existing Dexie version block; add `version(3)`.
- Never clear or reset content for a server answer. Never compute a role in TypeScript.
- Background opening never publishes presence.
- Lock names: `coauthor-upload:{db.name}` and `coauthor-open:{db.name}:{documentId}`.
- Timings: ask again at once, then 300 ms, doubling to 5 s; 3 s after the last change; look for work every 30 s; 3 documents at a time; 60 s each.
- Glossary words only (`GLOSSARY.md`). No `any` or inline lint disable without a comment explaining why.
- Tests wait for results, never for a length of time, unless a comment says why.
- `apps/web`'s live tests and the browser tests need `pnpm supabase start`.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **Someone keeps typing straight after a reconnect.** The offline backlog still becomes confirmed once they pause, and "Saved" returns (Task 2).
2. **One of many waiting documents can't be opened or never answers.** The others still upload (Task 5).
3. **The session ends mid-upload.** Nothing is recorded as uploaded that wasn't, and signing in again finishes it (Task 4).
4. **A document is removed from the device mid-upload** (access revoked). No upload record is left behind for it (Task 1).
5. **A browser without Web Locks.** The app works as before, with one warning and no uploader (Task 5).

---

### Task 1: The upload record

**Files:**

- Modify: `packages/editor/src/persistence.ts`, `packages/sync/src/database.ts`
- Test: `packages/editor/src/persistence.test.ts`, `packages/sync/src/database.test.ts`, `packages/sync/src/session.test.ts`, `packages/sync/src/removal.test.ts`

**Interfaces:**

- Produces, from `@coauthor/editor/persistence`:

```ts
/** The upload records table, for a database version after the one with CONTENT_STORES. */
export const CONTENT_UPLOAD_STORES = { contentUploads: 'key' };
export type ContentUploadRow = { key: string; through: number };
export type ContentDatabase = Dexie & {
  contents: Table<ContentRow, string>;
  contentUploads: Table<ContentUploadRow, string>;
};
/** `last` is the key's highest update row number. */
export type WaitingContent = { documentId: string; kind: 'content' | 'comments'; last: number };
export function waitingContent(db: ContentDatabase): Promise<WaitingContent[]>;
export function markUploaded(db: ContentDatabase, key: string, onServer: Y.Snapshot): Promise<void>;
```

- `contentTables(db)` also returns `db.contentUploads`.

- [ ] **Step 1: Write the failing tests** in `persistence.test.ts`, in `describe('upload records')`. Add the table to `TestDatabase`. Use the file's `write` helper; `Y.snapshot(doc)` stands for what the server has.
  - `content is waiting until the server has it`: after `write(id, 'hello')`, `waitingContent(db)` equals `[{ documentId: id, kind: 'content', last: expect.any(Number) }]`; after marking with the stored doc's snapshot, `[]`.
  - `comments are their own entry`: `kind: 'comments'` for `${id}:comments`; marking one leaves the other.
  - `an edit the snapshot lacks stays waiting`: take the snapshot, insert more, wait for the row, mark: still waiting. A later full snapshot clears it.
  - `a deletion counts as a change`: the same, with the later edit a deletion only.
  - `it stops at the first row the server lacks`: three edits; a snapshot with the first and third (build the server doc by applying those updates from two client docs) leaves `through` at the first row.
  - `an older answer never moves the record back`.
  - `compression keeps what is waiting`: call `compressYDocs(db)` (imported from `y-dexie` in this test only) with everything uploaded (stays `[]`), with some uploaded, and with none (both stay waiting, then clear with a full snapshot).
  - `a copy is waiting`: after `saveContent`.
  - `an empty document is not waiting`: attached, nothing written.
  - `clearing removes the record`, for `clearPersistence` and `clearAllPersistence`, and inside an aborted transaction it stays.
  - `marking after a clear writes nothing`: `db.contentUploads.count()` is 0 (Review Focus 4).

- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/editor exec vitest run src/persistence.test.ts`. Expected: FAIL, `waitingContent` is not exported.

- [ ] **Step 3: Implement.**
  - `waitingContent`: for each key in `contents`, the last primary key from `where('k').equals(key)` (`reverse().limit(1).primaryKeys()`), compared with the record. Read keys only, never update values.
  - `markUploaded`: one `rw` transaction over `contentTables(db)`. Return if the `contents` row is gone. Take the key's primary keys above `through`, `bulkGet` those rows, and walk them in order while `Y.snapshotContainsUpdate(onServer, Y.convertUpdateFormatV2ToV1(row.u))` holds. Put the record only if it moved.
  - Both clears delete the records in the same transaction.

- [ ] **Step 4: Run them.** Expected: PASS.

- [ ] **Step 5: Write the failing `packages/sync` tests.**
  - `database.test.ts`: the stores list gains `contentUploads` with schema `['key']`. `a version 2 database keeps its content, all of it waiting`: build one as the version 1 upgrade test does, with one content row and one update row, open `createLocalDatabase(name)`, and expect the content intact and that document from `waitingContent`.
  - `session.test.ts` and `removal.test.ts`: signing out, leaving, and a pulled removal leave `contentUploads` empty.

- [ ] **Step 6: Implement** in `database.ts`: `declare readonly contentUploads`, and `this.version(3).stores({ ...CONTENT_UPLOAD_STORES })` with no upgrade function. Version 1's block doesn't change.

- [ ] **Step 7: Run and commit.** `pnpm --filter @coauthor/editor test && pnpm --filter @coauthor/sync test && pnpm typecheck`. Expected: PASS.

```bash
git add packages && git commit -m "feat(editor, sync): record what the server has of each document"
```

---

### Task 2: The server's answer, and "Saved" too early

**Files:**

- Create: `apps/web/src/content/server-answer.ts`, `apps/web/src/content/server-answer.test.ts`
- Modify: `apps/web/src/content/content-connection.ts`, `apps/web/src/content/connection-state.ts` (comment on `synced`)
- Test: `apps/web/src/content/content-connection.live.test.ts`

**Interfaces:**

- Produces:

```ts
// server-answer.ts: collects one connection's sync messages.
export type ServerAnswer = {
  /** What the server has. */
  onServer: Y.Snapshot;
  /** Whether that is everything in `doc` now. */
  hasAllOf(doc: Y.Doc): boolean;
};
export function createAnswerReader(): {
  /** Reads a raw provider message; an answer when it completes one, else null. Ignores malformed ones. */
  read(message: onMessageParameters['message']): ServerAnswer | null;
  /** Forgets a half-read answer (the connection dropped). */
  reset(): void;
};

// createContentConnection gains two options:
onServerHas?: (onServer: Y.Snapshot) => void;
/** Tests: waits before asking again, and after the last change. */
askDelays?: { again: readonly number[]; afterChange: number };
export const DEFAULT_ASK_DELAYS = { again: [0, 300, 600, 1200, 2400, 5000], afterChange: 3000 };
```

- [ ] **Step 1: Reproduce the bug.** In `content-connection.live.test.ts`, `after offline edits, it never reads synced with nothing unsynced before the server has them all`:
  1. Connect and sync. `socket.disconnect()`, wait for `offline`, then make 20 separate insertions into `doc`.
  2. Slow the server so the gap can be seen: push an extension with a `beforeSync` hook that awaits 20 ms, onto `current.hocuspocus.configuration.extensions`.
  3. On every state change, when the state is `connected`, `synced` and `unsyncedChanges === 0`, compare `current.hocuspocus.documents.get('doc:' + documentId)`'s text with `doc`'s and record any difference.
  4. `socket.connect()`, wait until settled and the server has all 20, and expect no recorded difference.

- [ ] **Step 2: Run it.** `pnpm --filter @coauthor/web exec vitest run src/content/content-connection.live.test.ts -t "after offline edits"`. Expected: FAIL with at least one early reading. If it passes, also try an edit made while `getToken` is held back. If neither reproduces it, stop and tell the maintainer; the rest of the task still stands.

- [ ] **Step 3: Write the failing unit tests** in `server-answer.test.ts`, encoding messages with `y-protocols`' framing written by hand as bytes (`lib0` isn't a dependency): step 1 then step 2 gives an answer; `hasAllOf` is false for a missing insertion and for a missing deletion, and true when the server is ahead; an update message, or step 2 alone, gives null; `reset` drops a lone step 1; a truncated message gives null.

- [ ] **Step 4: Implement `server-answer.ts`.** A message is: name (string), type (`MessageType.Sync` is 0), sync type (0 is step 1, 1 is step 2), then a byte array. Read it with the `readVar…` methods on the message the provider's `message` event passes. Step 1 gives `Y.decodeStateVector`; step 2 gives `Y.decodeUpdate(update).ds`; together `Y.createSnapshot(ds, sv)`. `hasAllOf` is `Y.snapshotContainsUpdate(onServer, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(onServer.sv)))`.

- [ ] **Step 5: Use it in `content-connection.ts`.**
  - `onMessage` reads each message. The event fires before the provider applies it, so act on an answer in `queueMicrotask`, and only if this provider is still current and the state is `connected`.
  - Then call `onServerHas`, and decide `synced`: true when read-only, or when `hasAllOf(doc)`. If it is still false, ask again after the next `again` delay (the last repeats). `onSynced` no longer sets `synced`.
  - Once true, `synced` stays true until the connection drops. A new connect starts at false, with the reader reset and the delays from the start.
  - On each `doc` update, restart the `afterChange` timer. When it fires while `connected`, call `forceSync()`. `close`, `pause` and a dropped socket clear both timers.

- [ ] **Step 6: Add live tests.**
  - `edits keep coming after a reconnect: it still settles` (Review Focus 1): insert every 20 ms for a second from the moment it connects, then stop; it settles, and the server has everything.
  - `the server's answer is passed on after a pause in typing`: with `afterChange: 50`, `onServerHas` receives a snapshot containing the edit.
  - `a read-only connection is synced once the server answers`, with a local edit the server refused.

- [ ] **Step 7: Run and commit.** `pnpm --filter @coauthor/web exec vitest run src/content src/editor src/sharing`. Expected: PASS, the test from Step 1 included.

```bash
git add apps/web && git commit -m "fix(web): a document says Saved only once the server has every edit"
```

---

### Task 3: Open documents keep their record

**Files:**

- Modify: `apps/web/src/content/content-manager.ts`
- Test: `apps/web/src/content/content-manager.live.test.ts`

**Interfaces:**

- Consumes: `markUploaded`, `waitingContent` (Task 1); `onServerHas`, `askDelays` (Task 2).
- Produces: `createContentManager` options `askDelays?` (passed on) and `locks?: Pick<LockManager, 'request'>` (default `navigator.locks` when present). Each entry holds the promise of its last `markUploaded`, so Task 4 can wait for it.

- [ ] **Step 1: Write the failing tests**, with `askDelays: { again: [0, 50], afterChange: 50 }` in `managerFor`:
  - `an open document stops waiting once the server has it`: type in the content and add to the comments; `waitingContent(db)` becomes `[]`.
  - `changes received from others stop waiting too`, on a viewer's device.
  - `edits made offline stay waiting after the document closes`.
  - `released before it has caught up, it stays open until the server has everything`: release straight after `authenticated`, with 20 offline edits and Task 2's slowed server; the server gets them all.
  - `a document opened for a screen holds its lock until it closes`: with a fake `locks`, `coauthor-open:{db.name}:{id}` is requested with `mode: 'shared'` and let go when the entry closes, including when it closes before the lock is granted.

- [ ] **Step 2: Run them.** Expected: FAIL.

- [ ] **Step 3: Implement.** Pass `onServerHas` for each channel, calling `markUploaded(db, key, snapshot)` and catching with `console.warn`. `hasEditsInFlight` becomes: connected, not read-only, and not (`synced` with a count of 0). `acquire` requests the shared lock the first time an entry gets a lease; `closeEntry` releases it.

- [ ] **Step 4: Run and commit.** `pnpm --filter @coauthor/web exec vitest run src/content`. Expected: PASS.

```bash
git add apps/web && git commit -m "feat(web): open documents record what the server has"
```

---

### Task 4: Uploading a document in the background

**Files:**

- Modify: `apps/web/src/content/content-manager.ts`, `apps/web/src/test/fake-content.ts`
- Test: `apps/web/src/content/content-manager.live.test.ts`

**Interfaces:**

- Consumes: Task 3's entries.
- Produces:

```ts
export type UploadOutcome =
  /** Everything it could send is in; `refused` are the docs the server takes nothing for. */
  | { kind: 'finished'; refused: DocumentKind[] }
  /** Dropped, timed out, paused, or closed from elsewhere: try again later. */
  | { kind: 'interrupted' }
  /** The stored content can't be loaded. */
  | { kind: 'unreadable' };

// On ContentManager. The caller has checked that the server has the document.
uploadInBackground(documentId: Uuid, userId: Uuid): Promise<UploadOutcome>;
// Option: uploadTimeoutMs?: number (default 60_000).
```

- [ ] **Step 1: Write the failing tests:**
  - `uploads content and comments written offline, then closes`: outcome `{ kind: 'finished', refused: [] }`, `waitingContent` is `[]`, and the server's sockets close.
  - `nobody sees it`: another user with the document open records every awareness state; none has this user.
  - `a viewer's clean document finishes`: `refused` is `['content', 'comments']`, and nothing is waiting.
  - `a commenter's comment uploads beside a refused content edit`: `refused` is `['content']`, and only the content still waits.
  - `a document the user lost is refused`, both kinds, both waiting, content still stored.
  - `opened meanwhile, the screen shares the doc and is present; closed again, the upload finishes`.
  - `a drop, a pause, another user's resume, discard and closeAll each interrupt it`, with `test.each`.
  - `paused mid-upload, the rest stays waiting and a later upload finishes it` (Review Focus 3): 20 edits, the slowed server, `pause()` after the first acknowledgement.
  - `it gives up after its time limit`: `uploadTimeoutMs: 100` against a `getToken` that never resolves.
  - `content that can't load is unreadable`, using `unloadable`. Comments that can't load count as refused.
  - `while paused it is interrupted at once and connects nothing`.

- [ ] **Step 2: Run them.** Expected: FAIL, `uploadInBackground` is not a function.

- [ ] **Step 3: Implement.** An entry counts background holds apart from `leases`, and closes only when it has neither (keeping the release grace). An entry opened for a hold starts with `presence.setLocalState(null)`; `acquire` already sets `{}` over a null state. A doc is finished when it is refused, or `synced` and either read-only or at a count of 0. Before resolving `finished`, wait for the entry's last `markUploaded`. `closeEntry` resolves any hold as `interrupted`. Two calls for one document share a hold. The fake manager records `upload:{id}` and resolves `{ kind: 'finished', refused: [] }`.

- [ ] **Step 4: Run and commit.** Same command as Task 3. Expected: PASS.

```bash
git add apps/web && git commit -m "feat(web): the content manager uploads a closed document unseen"
```

---

### Task 5: The uploader

**Files:**

- Create: `apps/web/src/content/background-upload.ts`, `apps/web/src/content/background-upload.test.ts`
- Modify: `apps/web/src/main.tsx`, `apps/web/src/upgrade/stop-on-upgrade.ts`, `apps/web/src/upgrade/stop-on-upgrade.test.ts`

**Interfaces:**

- Consumes: `waitingContent`, `uploadInBackground`, `signedInUserId` from `@coauthor/sync`.
- Produces:

```ts
export type BackgroundUpload = {
  /** Looks for work now, if this tab holds the lock; joins a round in progress. */
  uploadNow(): void;
  /** Starts no more uploads and releases the lock. */
  stop(): Promise<void>;
};
/** Starts it. `null`, with one warning, without Web Locks. */
export function startBackgroundUpload(options: {
  db: LocalDatabase;
  content: Pick<ContentManager, 'uploadInBackground'>;
  locks?: Pick<LockManager, 'request' | 'query'> | undefined;
  events?: EventTarget; // default window
  intervalMs?: number; // default 30_000
  concurrency?: number; // default 3
}): BackgroundUpload | null;
```

- [ ] **Step 1: Write the failing tests**, with `fake-indexeddb`, a fake lock manager and a scripted `uploadInBackground`:
  - `uploads each waiting document once it holds the lock`, and nothing before.
  - `looks again on focus, online, uploadNow and the interval`; not on the interval while `navigator.onLine` is false.
  - `skips a document whose create hasn't synced, or was rejected` (`changeSeq` null), `one open in any tab` (its `coauthor-open` lock in `query().held`), and `everything when nobody is signed in`.
  - `at most three at a time`, with 5 waiting; a trigger during a round starts one more round after it, not a second alongside.
  - `one that never answers, is unreadable or throws doesn't stop the others` (Review Focus 2). An unreadable one isn't tried again; an interrupted one is, next round.
  - `refused changes are tried again only when something changed`: not in the next round; again after the document's `changeSeq` moves, after the own grant's moves, and after a new edit in that doc.
  - `a new comment uploads though the content was refused`.
  - `stop starts nothing more and releases the lock`; a second instance then takes over.
  - `without Web Locks it is null and warns once` (Review Focus 5).

- [ ] **Step 2: Run them.** `pnpm --filter @coauthor/web exec vitest run src/content/background-upload.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement.** A round reads `waitingContent`, drops remembered refusals that haven't changed, groups by document and filters as above. After `finished`, read `waitingContent` again and remember, for each doc in `refused` that still waits, `{ last, documentChangeSeq, grantChangeSeq }` under its content key. The own grant's key is `['document', id, 'user', userId]`.

- [ ] **Step 4: Wire it.** In `main.tsx`, start it after the content manager, and call `uploadNow()` in `onSignedIn` after `contentAuth.onSignedIn(userId)`. `stopOnUpgrade` takes `backgroundUpload: Pick<BackgroundUpload, 'stop'> | null` and stops it before `closeAll`; extend its tests.

- [ ] **Step 5: Run and commit.** `pnpm --filter @coauthor/web test && pnpm typecheck && pnpm lint`. Expected: PASS.

```bash
git add apps/web && git commit -m "feat(web): changes in closed documents upload by themselves"
```

---

### Task 6: Browser tests, docs and the full check

**Files:**

- Create: `apps/web/e2e/background-upload.e2e.ts`
- Modify: `apps/web/e2e/app.ts`, `apps/web/e2e/comments.e2e.ts`, `apps/web/playwright.config.ts`, `CLAUDE.md`, the spec (§5), the slice plan (5.8's row)

- [ ] **Step 1: Move `selectText` and `comment`** from `comments.e2e.ts` to `app.ts`, unchanged, and import them.

- [ ] **Step 2: Write the browser tests.** Ana owns the document and has it open; Ben is an editor.
  - `edits and a comment made offline upload after the document is closed`: Ben opens it and waits for `Saved`. `contextB.setOffline(true)`; he types a line and comments on it, then goes to All documents through the Main navigation. Wait until Ana no longer sees `Here now: {Ben}`. From then on, a `MutationObserver` in Ana's page records whether an image with that name ever appears. `contextB.setOffline(false)`. Ana sees the line and the comment (allow 45 s), and the observer recorded nothing.
  - `another tab uploads what a closed tab left`: Ben has a second tab on All documents; the first goes offline with the context, he types, and closes that tab; back online, Ana sees the line.
  - Add the file to the `chromium`, `firefox` and `webkit` lists in `playwright.config.ts`.

- [ ] **Step 3: Check that they can fail.** Comment out `startBackgroundUpload` in `main.tsx` and run them in Chromium. Expected: FAIL. Put it back; `git diff apps/web/src/main.tsx` is empty.

- [ ] **Step 4: Run them 10 times, alongside another file.** `pnpm --filter @coauthor/web exec playwright test background-upload sync-tabs --repeat-each=10 --workers=2`. Expected: all pass. A failure is a possible bug: find the cause.

- [ ] **Step 5: Run the flows this changes.** `pnpm --filter @coauthor/web exec playwright test skeleton access-changes comments comments-typing old-tabs manage-collaborators trash`. Expected: all pass, the typing guard included.

- [ ] **Step 6: Update the docs.** Spec §5: `version(3)` adds `contentUploads: 'key'`, local only. `CLAUDE.md`: add `waitingContent(db)` and `markUploaded(db, key, onServer)` to the persistence interface list. Slice plan: 5.8 done, with the date, both documents' paths and whether the bug reproduced.

- [ ] **Step 7: Run the full check and commit.** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: all pass.

```bash
git add apps/web CLAUDE.md docs && git commit -m "test(web): changes in closed documents upload; docs: 5.8 outcome"
```
