# Comment Data and Syncing Implementation Plan (task 4.10b)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Comment threads are stored, saved on the device and synced for every open document, and their highlights stay on their text through edits, undo and offline work.

**Architecture:** `packages/editor` gets a new entry point, `@coauthor/editor/comments`: functions that read and write threads in the comments `Y.Doc`, functions that place an anchor in the open document, and an editor plugin that tracks each highlight and rewrites an anchor an edit broke. `apps/web` opens the comments doc beside the content doc: a second session and a second connection on the same socket. Nothing new shows on screen except the status line and the Leave warning.

**Tech Stack:** TypeScript, Yjs relative positions, Tiptap/ProseMirror, `@tiptap/y-tiptap`, Hocuspocus provider, y-dexie, React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-comments-design.md` (approved 2026-12-16), section "4.10b", with "Anti-goals", "Constraints" and "What was tested". Spec §7.4 of `2026-12-01-domain-model-and-database-design.md` for the data.

## Global Constraints

- **Branch:** `feat/comment-data`, in the main checkout. It was cut from `feat/read-only-focus`; **move it onto `main` once that has merged, before building**. Never commit to `main` or touch `production`.
- **Files:** `packages/editor`, `apps/web` and the docs named here. Nothing in `apps/server`, `packages/shared`, `packages/sync` or `supabase/`: the server and the device's storage already handle the comments doc. Anything else: stop and ask.
- **No** new dependency (workspace ones included), migration or content schema change. `CONTENT_SCHEMA_VERSION` stays 1.
- **Comment code never writes to the content `Y.Doc`,** its undo history or the editor's document. A repair writes only a thread's `anchor`, in the comments doc.
- **The comments `Y.Doc` is the only owner of comments.** Never copy them into Dexie tables, Zustand or TanStack Query. The plugin keeps where highlights are, nothing else.
- **Never guess** where text went. No answer means no repair: losing a highlight is better than moving it to other text.
- No comment UI: no button, card, highlight or `?comment=`. That is 4.10c.
- Terms follow `GLOSSARY.md`: thread, comment, detached thread. Never "orphaned".
- Values: `body` trimmed, 1 to 10,000 characters. `quote` at most 500. Stretch limit: twice the quote's full length plus 200. Release grace: 30 seconds, shared by both docs.
- **Unit tests:** `pnpm --filter @coauthor/web exec vitest run --project unit <file>`; in `packages/editor`, `pnpm --filter @coauthor/editor exec vitest run <file>`. Anything that needs an editor is tested in `apps/web`, since `packages/editor`'s tests have no DOM. **Live tests:** `pnpm --filter @coauthor/web exec vitest run --project live <file>`.
- **Done when:** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` and `pnpm test:e2e` pass, with local Supabase running (`pnpm supabase start`).

## Proven before planning

Tried on 2026-12-16 with the repair built as a real editor plugin:

- **It matches the design's figures.** All 10 named offline edits in all 3 arrival orders came out as designed. In 901 random three-device runs: no disagreement, no repair that never settled, and 134 highlights lost although their text was there (15%; the design measured 136). In 2 runs the highlight also took in words that concurrent edits had put inside or beside the phrase, within the stretch limit and the same on every device (the design's test had 3).
- **`@tiptap/y-tiptap`'s `relativePositionToAbsolutePosition` can place an anchor,** but it always follows this device's own undone deletions. So resolve the anchor with `Y.createAbsolutePositionFromRelativePosition(…, false)` first, then hand it a fresh relative position for that place. Every character of a document using every kind of content came back exactly.
- **Undoing a deletion needs its own path.** The highlight is already gone when the undo happens, so a plugin that repairs only highlights still showing never brings it back.
- **A local edit can't be checked in the plugin's `apply`:** the binding writes it to the `Y.Doc` afterwards. The plugin records steps in `apply` and settles in its view's `update`, which runs after the binding's.
- **A seed alone doesn't make a run repeatable:** Yjs gives each doc a random client ID, which decides how concurrent edits merge. The random test sets the IDs too.
- **Cost:** in a 400-paragraph document, a typed character takes 0.5 ms with no threads, 0.7 ms with 20 and 4 ms with 200.
- **A second provider with `awareness: null`** works beside the content's on one socket, and byte arrays inside `anchor` survive the trip. But Hocuspocus drops a socket that hears nothing for 30 seconds, and presence is what keeps it alive. So the comments connection only starts beside the content's, and stops if that is refused for good.

## Review Focus

1. **Comments can't be loaded or are refused while the content is fine:** the document opens and edits as before, and the status line doesn't say "Syncing…" forever. Pinned in Task 5 and Task 6.
2. **A commenter closes the document right after commenting:** the comment still arrives, though nothing in the content is unsent. Pinned in Task 5.
3. **Text arrives that was already deleted elsewhere:** the open document doesn't change, so nothing prompts a fresh look, and the thread would stay "waiting" forever. Pinned in Task 3.
4. **The selection starts or ends outside text** (select all, an empty paragraph, a rule, a line break): the thread starts at the first character selected and ends at the last. Pinned in Task 2.
5. **Someone loses the right to comment while the document is open:** their device stops repairing at once, so it doesn't pile up changes the server refuses. Pinned in Task 3 and Task 6.

## File Structure

| File                                                                                                        | Responsibility                                                        |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `packages/editor/src/comment-threads.ts` (new)                                                              | The data: read, create, reply, edit, delete, resolve, reopen; who may |
| `packages/editor/src/comment-anchors.ts` (new)                                                              | Anchor to range and back; placed, detached or waiting; following text |
| `packages/editor/src/comment-tracking.ts` (new)                                                             | The editor plugin: where each highlight is, and repair                |
| `packages/editor/src/comments.ts` (new)                                                                     | The `@coauthor/editor/comments` entry point; re-exports the three     |
| `packages/editor/package.json`                                                                              | The `./comments` export                                               |
| `packages/editor/src/editor-extensions.ts`                                                                  | Adds tracking when given a comments doc                               |
| `apps/web/src/test/comment-devices.ts` (new)                                                                | Test devices: an editor, a content doc and a comments doc each        |
| `apps/web/src/editor/comment-anchors.test.ts` (new)                                                         | Placement and threads on real editors                                 |
| `apps/web/src/editor/comment-tracking.test.ts` (new)                                                        | Repair: named cases, offline cases, who repairs                       |
| `apps/web/src/editor/comment-random.test.ts` (new)                                                          | Random offline edits, fixed seeds                                     |
| `apps/web/src/editor/content-session.ts`                                                                    | Opens either doc                                                      |
| `apps/web/src/content/content-connection.ts`                                                                | Connects either doc; presence optional                                |
| `apps/web/src/content/content-manager.ts`                                                                   | Both docs per open document                                           |
| `apps/web/src/content/comment-access.ts` (new)                                                              | Whether this person may write comments now                            |
| `apps/web/src/editor/use-content-lease.ts`, `DocumentStatus.tsx`, `DocumentScreen.tsx`, `ContentEditor.tsx` | Both docs on screen: loading, status, banner, tracking                |
| `apps/web/src/sharing/leave-risk.ts`, `use-open-connection.ts`, `OpenShareDialog.tsx`                       | The Leave warning counts comments                                     |
| `apps/web/src/test/fake-content.ts`                                                                         | The fake manager has both docs                                        |

---

### Task 1: Threads and comments

**Files:** Create `packages/editor/src/comment-threads.ts`, `comment-threads.test.ts`, `comments.ts`. Modify `packages/editor/package.json` (`"./comments": "./src/comments.ts"`).

**Interfaces — produces:**

```ts
/** Yjs relative positions, encoded; always replaced whole (spec §7.4). */
export type Anchor = { from: Uint8Array; to: Uint8Array };

export type Comment = {
  id: string;
  authorId: string;
  /** Empty when deleted. */
  body: string;
  createdAt: string; // ISO
  editedAt: string | null;
  deleted: boolean;
};

export type Thread = {
  id: string;
  createdBy: string;
  createdAt: string;
  anchor: Anchor;
  quote: string;
  /** The selected text's full length, when `quote` was cut; otherwise `quote.length`. */
  quoteLength: number;
  resolved: { at: string; by: string } | null;
  comments: Comment[];
};

export const MAX_BODY = 10_000;
export const MAX_QUOTE = 500;

/** Every thread with a comment left in it, oldest first (then by ID). Never throws. */
export function readThreads(comments: Y.Doc): Thread[];

/** Each is one transaction. False, writing nothing, when the target is missing or the body is empty or too long. */
export function createThread(
  comments: Y.Doc,
  thread: {
    id: string;
    commentId: string;
    authorId: string;
    body: string;
    anchor: Anchor;
    /** The whole selected text; cut here. */
    quote: string;
  },
  now?: Date,
): boolean;
export function addReply(
  comments: Y.Doc,
  threadId: string,
  reply: { id: string; authorId: string; body: string },
  now?: Date,
): boolean;
export function editComment(
  comments: Y.Doc,
  threadId: string,
  commentId: string,
  body: string,
  now?: Date,
): boolean;
export function deleteComment(
  comments: Y.Doc,
  threadId: string,
  commentId: string,
  now?: Date,
): boolean;
export function resolveThread(
  comments: Y.Doc,
  threadId: string,
  userId: string,
  now?: Date,
): boolean;
export function reopenThread(comments: Y.Doc, threadId: string): boolean;

/** Your own comments only, and not deleted ones. */
export function mayChangeComment(comment: Comment, userId: string): boolean;
/** The thread's author, editors and the owner. */
export function mayResolveThread(thread: Thread, user: { id: string; isEditor: boolean }): boolean;
/** The threads map, for the plugin: `threads` in the comments doc. */
export function threadsMap(comments: Y.Doc): Y.Map<unknown>;
/** Replaces one thread's anchor, with `origin`. False when the thread is missing. */
export function replaceAnchor(
  comments: Y.Doc,
  threadId: string,
  anchor: Anchor,
  origin: unknown,
): boolean;
```

IDs are UUIDv7 made by the caller with `uuidv7` from `@coauthor/shared`, which this package doesn't depend on **(call)**.

**What reading skips:** a thread whose value isn't a `Y.Map`, whose `id` isn't its key, whose `createdBy`, `createdAt` or `quote` isn't a string, whose anchor doesn't decode, or whose `comments` isn't a `Y.Array`; a comment with a wrong type anywhere, or an `id` already seen in its thread. A body over the limit is cut to it. `quoteLength` counts only if it is an integer above `quote.length`. Resolved needs both `resolvedAt` and `resolvedBy`.

- [ ] **Step 1: Write the failing tests** in `comment-threads.test.ts`. Helper `sync(a, b)` exchanges updates both ways. Anchors here are any two encoded relative positions.

```ts
test('creates a thread with its first comment', /* readThreads gives exactly the Thread above, body trimmed */);
test.each(['', '   ', 'x'.repeat(10_001)])('refuses a body of %j', /* create, reply and edit: false, and the doc's state vector is unchanged */);
test('cuts a long quote and keeps its length', /* 700 characters: quote.length 500, quoteLength 700 */);
test('a reply to a resolved thread reopens it', /* resolved is null */);
test('a thread resolved while someone replies offline ends resolved', /* resolve on a, addReply on b (open there), sync both orders: resolved on both, both comments there */);
test('deleting empties the body and wins over an edit made at the same time', () => {
  // for both client ID orders: deleted true and body '' on both devices
});
test('deleted text is not in the current state', /* a fresh doc from encodeStateAsUpdate: JSON has no "secret" */);
test('a thread whose comments are all deleted is hidden, and a reply made meanwhile brings it back', …);
test('devices converge whatever order changes arrive in', () => {
  // two threads; replies, edits, deletions, resolve and reopen on three docs; the updates
  // applied to fresh docs in several orders: readThreads is the same everywhere
});
test('malformed data is skipped, never thrown', () => {
  // one good thread beside: a string, a Y.Map with no fields, id that isn't its key, anchor of
  // numbers, anchor bytes [255], comments as a plain array, a comment with a numeric body, a
  // repeated comment id: readThreads gives the good thread, and the good comments
});
test('who may change what', /* own, other's, own deleted; resolve: author, editor, neither */);
```

- [ ] **Step 2: Run them.** Expected: FAIL, the module is missing.
- [ ] **Step 3: Implement.** A deletion sets `deletedAt` and `body: ''`; reading shows an empty body whenever `deletedAt` is set, whatever `body` says. Editing a deleted comment returns false. Reopening deletes `resolvedAt` and `resolvedBy`.
- [ ] **Step 4: Run them, and `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** as `feat(editor): comment threads in the comments doc`.

---

### Task 2: Where a highlight is

**Files:** Create `packages/editor/src/comment-anchors.ts`, `apps/web/src/test/comment-devices.ts`, `apps/web/src/editor/comment-anchors.test.ts`. Modify `packages/editor/src/comments.ts`.

**Interfaces — consumes:** `Anchor`, `Thread` (Task 1). **Produces:**

```ts
export type Range = { from: number; to: number };
export type Placement =
  | ({ status: 'placed' } & Range)
  | { status: 'detached' }
  /** Names text this device hasn't received. */
  | { status: 'waiting' };

/** The characters in a selection: from its first to its last. Null when it holds none. */
export function textRange(doc: ProseMirrorNode, selection: Range): Range | null;
/** A range's text: a line break between blocks and for a hard break, nothing for a rule. */
export function quoteOf(doc: ProseMirrorNode, range: Range): string;
/** Null unless it resolves, as others resolve it, to exactly `range`. */
export function anchorFor(state: EditorState, range: Range): Anchor | null;
/** `undone`: follow this device's own undone deletions, which nobody else can. */
export function resolveAnchor(state: EditorState, anchor: Anchor, undone?: boolean): Placement;
/** As `resolveAnchor`, with the stretch limit. */
export function placeThread(
  state: EditorState,
  thread: Pick<Thread, 'anchor' | 'quoteLength'>,
): Placement;
/** Where `range` of `before` is in `after`, by their text; null when it can't be told. */
export function followText(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  range: Range,
): Range | null;
```

```ts
// apps/web/src/test/comment-devices.ts
export type Device = {
  content: Y.Doc;
  comments: Y.Doc;
  editor: Editor;
  /** Starts a thread on the first `phrase` in the document. */
  comment(phrase: string, threadId?: string): string;
  /** The highlighted text, or 'detached' or 'waiting'. */
  shows(threadId: string): string;
  /** How often this device has rewritten an anchor. */
  readonly repairs: number;
  destroy(): void;
};
export function device(options?: {
  content?: JSONContent | string;
  mayRepair?: () => boolean;
  /** Sets both docs' Yjs client ID, for runs that must repeat exactly. */
  clientId?: number;
}): Device;
/** Every block kind, every mark, a line break and a rule. `packages/editor`'s own fixture isn't exported. */
export const EVERY_KIND: JSONContent;
/** Exchanges one doc, both ways. */
export function exchange(kind: 'content' | 'comments', a: Device, b: Device): void;
/** Everything, between all of them, until nothing changes. */
export function syncAll(devices: Device[]): void;
/** Ends the current undo step, so the next edit is undone on its own. */
export function newUndoStep(device: Device): void;
```

Until Task 3, `repairs` is 0 and `shows` uses `placeThread`. `newUndoStep` finds the undo plugin in `editor.state.plugins` by its key, `y-undo$`, and calls its state's `undoManager.stopCapturing()`.

- [ ] **Step 1: Write the failing tests.**

```ts
test('every character of every kind of content comes back exactly', /* EVERY_KIND: for each, anchorFor then resolveAnchor gives the same range */);
test.each([
  ['select all', …], ['from an empty paragraph', …], ['across a rule', …], ['ending on a line break', …],
])('a selection %s becomes its text', /* textRange is first to last character; anchorFor isn't null */);
test.each(['an empty paragraph', 'a rule', 'nothing'])('%s has no text to comment on', /* null */);
test('the quote has a line break between blocks and for a line break', /* 'One\nTwo\nthree' */);
test('typing just before or after the phrase leaves the highlight, typing inside grows it', …);
test('deleting the first or last word shrinks it', /* 'brave new' → 'new'; → 'brave' */);
test('deleting the whole phrase, or its paragraph, detaches it', …);
test('a comment that arrives before its text waits, then is placed', …);
test('the device that undid a deletion sees what the others see', /* after undo without repair: 'detached' on both; resolveAnchor(…, true) is placed on the undoing one only */);
test('a range over twice the quote plus 200 characters is detached', /* quoteLength 9: 218 placed, 219 detached; a cut quote uses quoteLength */);
```

`followText`, as a table with `'|'` around the range: Enter before, inside and after the phrase; joined to the block above; made a heading or a list; typing at the top; the phrase itself replaced (null); one of two identical words beside each other removed (a range or null, never outside them).

- [ ] **Step 2: Run them.** Expected: FAIL, the module is missing.
- [ ] **Step 3: Implement.**
  - **Waiting:** an anchor end names an item (`client`, `clock`) the content doc hasn't got: `Y.getState(doc.store, client) <= clock`.
  - **Placing:** as in "Proven before planning". Detached when the place isn't in a `Y.XmlText`, when that text or any parent is deleted, or when `from >= to`.
  - **`from`** is made with association 0, so it names the first character; **`to`** with -1, so it names the last.
  - **`followText`:** each document as a string of its characters, `￼` for a leaf that isn't text, with each one's position. Set aside the longest common start, then the longest common end of what is left. A range end inside either moves with it; one in the middle gives null.
- [ ] **Step 4: Run them, and `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** as `feat(editor): place a comment thread in the document`.

---

### Task 3: Keeping highlights on their text

**Files:** Create `packages/editor/src/comment-tracking.ts`, `apps/web/src/editor/comment-tracking.test.ts`. Modify `comments.ts`, `editor-extensions.ts`, `apps/web/src/test/comment-devices.ts`.

**Interfaces — consumes:** Tasks 1 and 2. **Produces:**

```ts
export type CommentTrackingOptions = {
  comments: Y.Doc;
  /** Asked before each repair: may this person write comments now, and is the content readable? */
  mayRepair: () => boolean;
};
export const CommentTracking: Extension<CommentTrackingOptions>; // name: 'commentTracking'
/** Where each thread is, by ID; empty without tracking. A new map only when something changed. */
export function threadPlacements(state: EditorState): ReadonlyMap<string, Placement>;

// editor-extensions.ts
export function editorExtensions(
  doc: Y.Doc,
  presence?: PresenceCursorsOptions,
  comments?: CommentTrackingOptions,
): Extensions;
```

**How it works.** Plugin state is `{ placements, steps }`.

- `apply`, for a transaction that changes the document while any thread is known, appends a step: the mapping for this device's own edit, or the documents before and after for one from the binding (`ySyncPluginKey` meta `isChangeOrigin`), noting `isUndoRedoOperation`. It also maps placed ranges through an own edit, so what is drawn stays in the document.
- The plugin view **settles** in `update` when there are steps, and whenever threads change in the comments doc. It places every thread. A thread has broken if it was placed and is now gone or holds different text, or if the last step is an undo or redo.
- For a broken thread, and only if `mayRepair()`: follow the old range through the steps. An own edit: `mapping.map(from, 1)` and `map(to, -1)`. An undo or redo: `resolveAnchor(…, true)`, else as an incoming one. Incoming: `followText`. Null anywhere means no repair.
- Write only if the result is wider than where the thread is now, and `anchorFor` can make it. `replaceAnchor` uses the plugin's own origin, which its observer ignores.
- Then one transaction with the plugin's meta sets the new placements and clears the steps. It doesn't change the document and isn't undoable.

- [ ] **Step 1: Write the failing tests** on "First line / Hello brave new world / Last line", thread on "brave new". `EDITS`, exported from `comment-devices.ts` for Task 4: Enter before, inside and after it; join to the paragraph above; heading; bullet list; Enter before plus typing at the top; Enter before plus typing "bold " inside; cut the paragraph and paste it lower; delete the words.

```ts
test.each(EDITS)('%s, on a device that has the comment', /* shows the expected words on both devices after syncAll; 'detached' for cut and paste and for delete */);
test.each(EDITS)('%s, then undone', /* 'brave new' on both devices, and on a third opened afterwards from stored state */);
test('deleted in two steps, then both undone', /* 'brave new' everywhere */);
test('undone after someone else edited around it', …);

// The offline case (maintainer, 2026-12-16).
describe.each(['content first', 'comments first', 'through a third device while the commenter is away'])('%s', () => {
  test.each(EDITS)('%s, before the comment arrived', /* exact words, the same on all three */);
});

test('repairs stop once everyone has synced', /* after syncAll, two more: repairs unchanged */);
test('nothing is written when mayRepair is false', /* repairs 0, the comments doc's state vector unchanged; another device's repair still shows here */);
test('a repair changes no content and no undo step', /* content state vector the same before and after; undo reverts the edit, not the repair */);
test('trimming a word is not a break, and undoing it restores the highlight', /* repairs 0 after the trim */);
test('text that arrives already deleted turns waiting into detached', /* the document doesn't change */);
test('a commenter, whose editor is read-only, repairs a break that arrives', …);
test('a new thread, a deletion and a reply from elsewhere update the placements', …);
test('typing far from every thread keeps the same placements map when nothing moved', …);
test('destroying the editor stops listening', /* a later change in the comments doc does nothing */);
```

In `packages/editor/src/editor-extensions.test.ts`, the "adds no node, mark or attribute" test also runs with comments.

- [ ] **Step 2: Run them.** Expected: FAIL, the extension is missing.
- [ ] **Step 3: Implement** as above. Also settle after a content `Y.Doc` transaction while any thread is waiting, since text can arrive without changing the document.
- [ ] **Step 4: Run them, the whole `packages/editor` suite and `src/editor` in `apps/web`.** Expected: PASS.
- [ ] **Step 5: Commit** as `feat(editor): keep comment threads on their text`.

---

### Task 4: Random offline edits

**Files:** Create `apps/web/src/editor/comment-random.test.ts`.

**Consumes:** `device`, `exchange`, `syncAll`, `newUndoStep`.

- [ ] **Step 1: Write the test.** 200 fixed seeds, with client IDs 1, 2 and 3, so a seed always gives the same run. Three devices, four paragraphs of six unique words, a thread on two neighboring words started within the first five of 14 steps. Each step is a random device and one of: Enter, join, heading, list, insert a word, delete up to four characters, undo, bold, exchange content, exchange comments. Then `syncAll`. The seed and its steps are in every failure message.

It asserts, for every seed:

- no error but ProseMirror's own `Cannot join … onto …` from an edit, which ends that run. An error from anywhere else fails;
- all three devices show the same for the thread;
- one more `syncAll` writes nothing;
- the thread and its comment are still there, unchanged but for `anchor`;
- a shown highlight is within the stretch limit.

Over all seeds: the share of runs whose highlight is lost although the exact phrase is in the document is at most **25%** (15% measured; write the rate this test finds in a comment beside the limit), and at least 180 runs finish.

- [ ] **Step 2: Run it.** Expected: PASS in well under a minute; give it a 120-second timeout. A failure is a finding: debug it, don't change the seed.
- [ ] **Step 3: Check that it can fail:** make `followText` return null for one run. Expected: FAIL on the 25% limit. Put it back.
- [ ] **Step 4: Commit** as `test(web): random offline edits around a comment`.

---

### Task 5: The second connection

**Files:** Modify `apps/web/src/editor/content-session.ts`, `apps/web/src/content/content-connection.ts`, `content-manager.ts`, `apps/web/src/test/fake-content.ts`. Tests: `content-session.test.ts`, `content-connection.live.test.ts`, `content-manager.live.test.ts`, `fake-content.test.ts`.

**Interfaces — produces:**

```ts
export function openContentSession(db: LocalDatabase, documentId: Uuid, kind?: DocumentKind): ContentSession; // default 'content'

createContentConnection({ kind, presence?, … }) // kind: DocumentKind; without presence, `awareness: null`

export type ContentLease = {
  // as today, for the content; `subscribe` now reports either doc's changes
  readonly comments: {
    readonly session: ContentSession;
    getState(): ConnectionState;
  };
};
export type ConnectionWatch = {
  // as today, and:
  getCommentsState: () => ConnectionState | null;
};
```

The comments key on the device is `{documentId}:comments`; the name on the server is `documentName(documentId, 'comments')`.

**Rules:**

- Both sessions open at once. The content connects exactly when it does today. **The comments connect when the content has also loaded** and may connect (see "Proven before planning").
- Pause, resume, `closeAll`, `discard` and a switch of user act on both. Comments refused for good don't affect the content. Content refused for good pauses the comments: every such refusal is about the whole document.
- A released document closes once **neither** has edits in flight, or after the grace.
- If comments fail to load, they never connect and the content carries on. If content fails to load, neither connects.
- Closing: connections first, then presence, then sessions.

- [ ] **Step 1: Write the failing tests.** Unit: a session of kind `comments` saves under its own key, and clearing the document (`clearPersistence`) clears both. The fake manager gets `setCommentsState(documentId, state)`. Live, against the real server:

```ts
test("a comment reaches another user's device and survives a reload", …);
test("a commenter's comment sent just before closing still arrives", /* content read-only, nothing unsent in it; release at once; the server has it; then the entry closes */);
test('each connection has its own answer', /* commenter: content readOnly true, comments readOnly false; viewer: both true */);
test('a role change moves each connection', /* commenter → viewer: comments turn read-only while open; → editor: both writable */);
test('an outdated app may still comment', /* schemaVersion 0: content readOnly, comments writable, and a comment arrives */);
test('one socket carries both', /* openSockets.size 1; asked has both names */);
test('pause, resume, discard and closeAll act on both', …);
test('comments that cannot load leave the content connected', /* the comments session's `loaded` rejects: content synced, comments waiting */);
test('comments never connect when the content cannot load', …);
test('a content refusal stops the comments too', /* access revoked while open: content refused, and no comments connection is left open or retried */);
test('presence still works, and none goes out on the comments connection', …);
```

The existing tests that compare `asked` or `admitted` with exact lists now also get the comments name; change those lists, not what they prove.

- [ ] **Step 2: Run them.** Expected: FAIL, `lease.comments` is undefined.
- [ ] **Step 3: Implement.** In the manager, each entry holds two of `{ session, connection, loaded }` and the checks above loop over them; presence belongs to the content's.
- [ ] **Step 4: Run both live files and the unit tests that use the fake manager.** Expected: PASS.
- [ ] **Step 5: Commit** as `feat(web): open and sync a document's comments beside its content`.

---

### Task 6: On screen

**Files:** Create `apps/web/src/content/comment-access.ts`, `comment-access.test.ts`. Modify `use-content-lease.ts`, `DocumentStatus.tsx`, `DocumentScreen.tsx`, `ContentEditor.tsx` (in `apps/web/src/editor`), `leave-risk.ts`, `use-open-connection.ts`, `OpenShareDialog.tsx` (in `apps/web/src/sharing`), and the tests of each.

**Interfaces — produces:**

```ts
// comment-access.ts
/** Whether this person may write comments now: role, Trash, and the comments connection's answer. */
export function mayWriteComments(input: {
  role: Role | null;
  trashed: boolean;
  /** Comments are in the doc on this device. */
  loaded: boolean;
  connection: ConnectionState;
}): boolean;

// use-content-lease.ts, added to what it returns
comments: { state: ContentState; connection: ConnectionState };
// `saveFailed` is now either doc's.

// DocumentStatus.tsx
export function statusFor(connections: { content: ConnectionState; comments: ConnectionState | null }, online, savedOnDevice?, createRejected?): Status | null;

// leave-risk.ts
export function leaveMayLoseEdits(role: Role, content: ConnectionState | null, comments: ConnectionState | null): boolean;

// ContentEditor props, added
comments?: Y.Doc;
mayRepairComments?: boolean;
```

- **`mayWriteComments`** is true for an owner, editor or commenter, not trashed, loaded, unless the connection is refused or connected read-only. Offline or still connecting, the local role decides.
- **The status line:** the content's status if it isn't a success; otherwise the comments' if that isn't; otherwise "Saved" if either says so, else "Up to date". A refusal of the content still says nothing; a refusal of only the comments is ignored. `comments: null` means they couldn't be loaded, and the line is about the content alone.
- **The Leave warning:** an editor, when either may be unsent; a commenter, when comments may; never a viewer. An unknown state counts as maybe.
- **`ContentEditor`** passes `comments` to `editorExtensions`. Its `mayRepair` reads a ref of `mayRepairComments`, and is false from the moment `onContentError` fires, in the same call, not on the next render.

- [ ] **Step 1: Write the failing tests.**

```ts
// comment-access: a table of role × trashed × loaded × connection state
// DocumentStatus
test.each([
  ['content syncing, comments saved', 'Syncing…'],
  ['content saved, comments unsent', 'Syncing…'],
  ['both in', 'Saved'],
  ["a commenter's, both in", 'Saved'],
  ["a viewer's, both in", 'Up to date'],
  ['content saved, comments offline', 'Offline · changes saved on this device'],
  ['content saved, comments refused', 'Saved'],
  ['content saved, comments not loaded', 'Saved'],
  ['content refused, comments saved', null],
])('%s', …);
// leave-risk: the rules above, as a table. OpenShareDialog: a commenter with an unsent comment is warned.
// DocumentScreen
test('a failed save of comments shows the same banner', …);
test('a document whose comments cannot load opens and edits as usual', …);
test('an edit that breaks a highlight repairs it', /* a thread in the stored comments doc; press Enter before its text; its anchor changes */);
test('no repair for a viewer, in Trash, or once the server says read-only', …);
test('an outdated app without a content error still repairs', /* appOutdated, content read-only, comments writable */);
// ContentEditor
test('no repair from a content error on', /* the failing update itself repairs nothing */);
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run everything in "Done when".** Expected: all pass. The e2e files that wait for "Saved" or "Up to date" as a commenter need the new word; none exist today, so a failure there is a finding.
- [ ] **Step 5: Commit** as `feat(web): comments count in the status line and the Leave warning`.

---

## Finishing

Report what was built, the files changed and the tests added. There is no migration to push. Mention for review: highlights aren't drawn until 4.10c, so nothing of this is visible yet but the status line and the Leave warning.
