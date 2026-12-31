# Save Again on the Device Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An edit that couldn't be saved on the device is saved again until the device has it, and neither leaving the document nor a reset loses it meanwhile.

**Architecture:** `attachPersistence` works out what the device lacks of the open document and saves that as one update, on a timer and whenever something else saves. `saveFailed` stops being permanent, and the content manager follows it: a document with unsaved edits outlives its screen, a reset saves first, and the browser asks before the tab closes.

**Tech Stack:** TypeScript, Yjs, `y-dexie`/Dexie, React, Vitest, Playwright. No new dependency.

**Spec:** [`docs/superpowers/specs/2026-12-30-save-again-design.md`](../specs/2026-12-30-save-again-design.md)

## Global Constraints

- No migration, Dexie version, document schema, server or dependency change.
- Tries come 1, 2, 4, 8 and 16 seconds after one another, then every 30.
- Only `packages/editor/src/persistence.ts` touches `y-dexie`'s table.
- Banner words, exactly:
  - offline: `Couldn't save changes on this device. Keep the app open and go online to sync them.`
  - online: `Couldn't save changes on this device. Keep the app open until this document says Saved.`
- "Unsaved" keeps its meaning in the content manager: neither saved on the device nor on the server (`isUnsaved`).
- Tests wait for a result, never a length of time. A new browser test runs at least 10 times, alongside others.
- Branch: `fix/save-again`, from `main` with 5.13 merged.
- Only one run at a time may use local Supabase (live, database, server and browser tests).

## Review Focus

1. **Typing on while the device is full.** Each keystroke fails; tries must not come faster than the schedule (Task 1).
2. **A reader whose device is full while a colleague types.** The server has everything, so the document closes normally and nothing is asked on leaving (Tasks 2 and 4).
3. **A document removed from the device while it waits in the background.** It must close, and must not write its content back (Tasks 1 and 2).
4. **An edit made during a try.** If it fails, the document isn't counted as saved (Task 1).
5. **Only a deletion failed.** It leaves no new text to compare, and still has to be saved (Task 1).

---

### Task 1: Save what the device lacks

**Files:**

- Modify: `packages/editor/src/persistence.ts` (`PersistenceHandle`, `attachPersistence`)
- Test: `packages/editor/src/persistence.test.ts` (`describe('a failed save')`)

**Interfaces:**

- Consumes: `failNextUpdate()` (test helper from 5.13), `madeIn`, `contentTables`, `UPDATES_TABLE`.
- Produces, on `PersistenceHandle`:
  - `readonly saveFailed: boolean`: true from a failed save until the device has everything the doc has. Also false once the content is removed from the device.
  - `onSaveError(listener: (error: unknown) => void): () => void`: unchanged, each failed save of an edit. A failed try doesn't call it.
  - `onSaveFailedChange(listener: () => void): () => void`: called when `saveFailed` changes, either way.
  - `saveMissing(): Promise<boolean>`: tries now, or joins the try in progress. Resolves whether the device has everything (`!saveFailed`). Never rejects.
  - `attachPersistence`'s options gain `saveRetryMs?: readonly number[]`, default `[1000, 2000, 4000, 8000, 16_000, 30_000]`; the last one repeats.

- [ ] **Step 1: Write the failing tests** in `describe('a failed save')`. A helper `fill()` mocks `updates().add` with `mockRejectedValue(new DOMException('full', 'QuotaExceededError'))` and returns the spy; `mockRestore()` makes room. Attach with `saveRetryMs: [20]` unless stated.

```ts
it('is saved again with everything typed since', async () => {
  // "first" saved; fill(); type "failed "; delete "first "; make room; type "later "
  await vi.waitFor(() => expect(handle.saveFailed).toBe(false));
  expect(await read(id)).toBe('failed later ');
  expect(text(otherTabDoc)).toBe('failed later '); // attached in another TestDatabase throughout
});
it('is saved again when only a deletion failed', async () => {
  // "one two" saved; fill(); delete "one "; make room
  await vi.waitFor(async () => expect(await read(id)).toBe('two'));
});
it('is tried again until it works, no faster than the schedule', async () => {
  // saveRetryMs: [20, 60_000]; fill(); type 'a', wait for the second try (contents.get or add calls),
  // then type 20 more characters: each fails by itself, and no third try starts
  expect(tries()).toBe(2);
  expect(handle.saveFailed).toBe(true);
});
it('is tried at once when another edit saves', async () => {
  // saveRetryMs: [60_000]; mockRejectedValueOnce; type 'failed '; then type 'later '
  await vi.waitFor(async () => expect(await read(id)).toBe('failed later '));
});
it("isn't over while an edit made during the try fails", async () => {
  // failNextUpdate-style: during the try's transaction, type 'more' whose own save fails
  expect(await firstTry).toBe(false);
  await vi.waitFor(async () => expect(await read(id)).toContain('more'));
});
it('tells of each change, once', async () => {
  // onSaveFailedChange: called once on the first of two failures, once when all is saved
  expect(seen).toEqual([true, false]);
});
it('writes no row when nothing is missing', async () => {
  const before = await updateRowsFor(id);
  expect(await handle.saveMissing()).toBe(true);
  expect(await updateRowsFor(id)).toBe(before);
});
it('writes nothing after a detach, a replacement or a removal', async () => {
  // test.each: handle.detach(); replaceContent(db, id, new Y.Doc()); clearPersistence(db, id)
  // each with a failed save before it, then make room and `await handle.saveMissing()`
  expect(await updateRowsFor(id)).toBe(rowsRightAfter);
});
it('is over once the content is removed from the device', async () => {
  // fill(); type; clearPersistence → onSaveFailedChange called, saveFailed false
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --filter @coauthor/editor exec vitest run src/persistence.test.ts -t "a failed save"`
Expected: the new tests FAIL (`saveMissing is not a function`, `saveFailed` stays true); the four old ones pass.

- [ ] **Step 3: Implement.** One try is this algorithm, over `stored` (`y-dexie`'s doc, which has every edit):

```ts
const failuresBefore = failures; // counted in onProviderError
await db.transaction('rw', contentTables(db), async () => {
  const row = await db.contents.get(key);
  if (!row || (row.replacement ?? 0) !== replacement) return; // removed or replaced: not ours to write
  const onDevice = new Y.Doc();
  for (const { u } of await rowsOf(key)) Y.applyUpdateV2(onDevice, u);
  const from = Y.encodeStateVector(onDevice);
  // Deletions are in every such update, so the snapshot decides whether it adds anything.
  if (Y.snapshotContainsUpdate(Y.snapshot(onDevice), Y.encodeStateAsUpdate(stored, from))) return;
  const u = Y.encodeStateAsUpdateV2(stored, from);
  madeIn.set(u, stored);
  await db.table(UPDATES_TABLE).add({ k: key, u, f: 1 });
});
if (failures === failuresBefore) /* saveFailed = false, and tell */ ;
```

Around it: one try at a time; the next is scheduled when one ends without success, and by the first failure if none is scheduled. A further failed edit doesn't reschedule. While `saveFailed`, a subscription to `Dexie.on('storagemutated')` starts a try when a commit touched this database's updates table; it ends with `saveFailed` or the detach. A failed try leaves the timer to the schedule. `detach` clears the timer and the subscription. `onStoredDestroy`, when not replaced, sets `saveFailed` to false and tells, before `detach` clears the listeners.

- [ ] **Step 4: Run the whole file**

Run: `pnpm --filter @coauthor/editor exec vitest run src/persistence.test.ts`
Expected: PASS, no uncaught errors. Update the comment on `saveFailed`, which says "Sticky while attached".

- [ ] **Step 5: Run the new tests 10 times**, five at once. Expected: PASS each time.

- [ ] **Step 6: Commit** `feat(editor): save again what the device lacks (5.16)`

### Task 2: A document with unsaved edits outlives its screen

**Files:**

- Modify: `apps/web/src/editor/content-session.ts`, `apps/web/src/editor/use-content-lease.ts`, `apps/web/src/content/content-manager.ts`
- Test: `apps/web/src/content/content-manager.live.test.ts`

**Interfaces:**

- Consumes: Task 1's handle.
- Produces, on `ContentSession`: `onSaveFailedChange(listener: () => void): () => void`, replacing `onSaveFailed`; `saveMissing(): Promise<boolean>`.
- `ContentManager`'s public interface is unchanged.

- [ ] **Step 1: Change the two tests that pin the old behaviour.** `an edit that failed to save is gone from the list once its document closes` and `that lock goes when the document closes` close it with `manager.closeAll()` instead of `lease.release()`.

- [ ] **Step 2: Write the failing tests**

```ts
test('left with an unsaved edit, a document stays open until the device has it', async () => {
  // never on the server; fillDevice(db); type; lease.release()
  expect(manager.unsavedDocuments()).toEqual([documentId]);
  // the unsaved lock is still held; then make room
  await vi.waitFor(() => expect(manager.unsavedDocuments()).toEqual([]));
  await vi.waitFor(() => expect(held).toEqual([])); // the open lock too: it has closed
  expect(text(await reopened)).toBe('only in the open document');
});
test('or until the server has it', async () => {
  // offline, device stays full, release; then startServer(server.port)
  // closes, and serverText(...) is the edit
});
test('opened again meanwhile, it shows the edit', async () => {
  expect(again.session.doc).toBe(lease.session.doc);
});
test('left with an unsaved edit, it closes when it is removed from the device', async () => {
  // release, then removeDocumentLocally / clearPersistence, then make room
  await vi.waitFor(() => expect(held).toEqual([]));
  expect(await db.contents.count()).toBe(0);
});
test("someone else's change that failed to save doesn't keep it open", async () => {
  // as "someone else's change that failed to save isn't listed", then viewer.release()
  await vi.waitFor(() => expect(held).toEqual([]));
});
```

`fillDevice` returns a function that makes room; its existing callers ignore it.

- [ ] **Step 3: Run them to see them fail**

Run: `pnpm --filter @coauthor/web exec vitest run src/content/content-manager.live.test.ts -t "unsaved edit|the server has it|shows the edit|keep it open"`
Expected: FAIL: the list is empty right after `release()`.

- [ ] **Step 4: Implement.** `closeIfUnused` also returns while `hasUnsaved(entry)`. `unsavedChanged` ends with `closeIfUnused(entry)`, and is subscribed through `onSaveFailedChange` on both sessions. The release grace period still applies only to edits in flight. In `use-content-lease.ts` only the subscription's name changes, so the banner goes by itself. Update the comments on `closeIfUnused` and `unsavedDocuments`.

- [ ] **Step 5: Run the file, then `src/auth` and `src/sync`** (sign-out and the rail read `unsavedDocuments`)

Run: `pnpm --filter @coauthor/web exec vitest run src/content/content-manager.live.test.ts src/auth src/sync src/content/background-upload.test.ts`
Expected: PASS. A test that leaves a document unsaved at its end may now need `closeAll`.

- [ ] **Step 6: Commit** `feat(web): a document with unsaved edits stays open until they are saved (5.16)`

### Task 3: Save before a reset

**Files:**

- Modify: `apps/web/src/content/reset-refused.ts`, `apps/web/src/content/content-manager.ts` (`resetDoc`), `apps/web/src/content/unsaved-lock.ts` (comment only)
- Test: `apps/web/src/content/reset-refused.test.ts`, `apps/web/src/content/content-manager.live.test.ts`

**Interfaces:**

- Consumes: `ContentSession.saveMissing()`.
- Produces: `ResetOptions` loses `otherUnsaved` and gains `saveUnsaved: () => Promise<boolean>`: saves both docs' unsaved edits on the device; resolves whether nothing is unsaved any more. In the manager: for each channel, `!isUnsaved(channel) || (await channel.session.saveMissing())`.

- [ ] **Step 1: Write the failing unit tests**, replacing the two on `otherUnsaved`:

```ts
test.each(['commenter', 'viewer'])('as a %s, waits while something cannot be saved', async (role) => {
  expect(await reset(session, server.content, { saveUnsaved: () => Promise.resolve(false) })).toBe('failed');
  expect(await db.refusedEdits.count()).toBe(0);
});
test('sets aside what is saved only now', async () => {
  // saveUnsaved: saves ' late' into the session's storage, then resolves true
  expect(await reset(...)).toBe('reset');
  expect(copyText).toContain('late');
});
test('asks other tabs only once its own edits are saved', async () => {
  // saveUnsaved resolves false: unsavedElsewhere is never called
});
```

- [ ] **Step 2: Change the live tests**
  - `two tabs that both have such edits don't wait for each other` becomes `two tabs that both have such edits both end up in the copy`: expects one record, whose copy contains `'unsaved'` and `'unsaved too'`.
  - `once the tab with the edit has closed, the other resets`: the first tab's device stays full (`fillDevice`), or it would save the edit and let go by itself.
  - `a commenter's comment that couldn't be saved outlasts the reset`: no longer waits for the server. Drop the wait for a second try; the reset ends while the comments are held back, and the comment is there after `letGo()`.
  - New: `a viewer's comment that couldn't be saved is in the notice`: role lowered to viewer, `failToSave` on `remark(...)`; expects a `comments` record with `comments: 1`.
  - New: `while the device stays full, nothing is reset`: after a second try (`coauthor-reset:` requests, as in the commenter's test) `heard` hasn't been called and the text is still shown; with room, it resets and the copy has the edit.

- [ ] **Step 3: Run them to see them fail**

Run: `pnpm --filter @coauthor/web exec vitest run src/content/reset-refused.test.ts src/content/content-manager.live.test.ts -t "reset|unsaved|couldn't be saved|device stays full|cannot be saved|saved only now"`
Expected: the new and changed tests FAIL.

- [ ] **Step 4: Implement.** `wouldLose` becomes `!(await saveUnsaved()) || (await unsavedElsewhere())`. The first check moves before `storedContent` is read, so what it saves is in the copy. The second, just before the swap, stays: what it saves changes the stamp, which stops this reset and leaves it to the next try. `mayWriteComments` stays for the settling of threads. Correct the comments on `ResetOptions` and `heldElsewhere` (the order of saving, not the rule there, now keeps two tabs from waiting for each other).

- [ ] **Step 5: Run both files whole.** Expected: PASS. Then the changed live tests 10 times, two at once.

- [ ] **Step 6: Commit** `fix(web): a reset saves everything on the device first (5.16)`

### Task 4: Ask before the tab closes, and the banner's words

**Files:**

- Create: `apps/web/src/content/ask-before-leaving.ts`, `apps/web/src/content/ask-before-leaving.test.ts`
- Modify: `apps/web/src/main.tsx`, `apps/web/src/editor/DocumentBanner.tsx`
- Test: `apps/web/src/editor/DocumentRoute.test.tsx`

**Interfaces:**

- Produces: `askBeforeLeaving(content: Pick<ContentManager, 'unsavedDocuments' | 'onUnsavedChange'>, target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void`. Returns the stop function.

- [ ] **Step 1: Write the failing tests**

```ts
test('asks only while a document has unsaved edits', () => {
  // a fake content: a list and a listener
  expect(leave().defaultPrevented).toBe(false);
  setUnsaved([documentId]);
  expect(leave().defaultPrevented).toBe(true); // a cancelable 'beforeunload' Event
  setUnsaved([]);
  expect(leave().defaultPrevented).toBe(false);
});
test('listens only while needed', () => {}); // no 'beforeunload' listener before, or after; one between two changes
```

In `DocumentRoute.test.tsx`, change the two constants to the new words, and add: once the save works again, the alert goes and the status line says `Offline · changes saved on this device` again.

- [ ] **Step 2: Run them to see them fail.** `pnpm --filter @coauthor/web exec vitest run src/content/ask-before-leaving.test.ts src/editor/DocumentRoute.test.tsx`. Expected: FAIL (no such module; old words).

- [ ] **Step 3: Implement.** The listener calls `event.preventDefault()`. It is there only while needed because a page with one can't use the browser's back/forward cache in every browser. In `main.tsx`, call it right after `contentAuth` is made. Change the two banner texts, and the comment that says changes are lost if the document is closed.

- [ ] **Step 4: Run them again, with `src/editor`.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): ask before closing the tab loses unsaved edits (5.16)`

### Task 5: Browser test with a device that is really full

**Files:**

- Create: `apps/web/e2e/save-again.e2e.ts`
- Modify: `apps/web/playwright.config.ts` (add it to `chromium` only: the limit is set through Chromium's debugging protocol)

What was measured for this (2026-12-30): an ordinary test context never enforces a limit, so it needs `chromium.launchPersistentContext(testInfo.outputPath('profile'), { baseURL })`. The limit (`Storage.overrideQuotaForOrigin`) must be set before the page first writes, as Chromium remembers the room it saw. The filler must be random bytes, as Chromium compresses. Filled down to 64-byte pieces, even a 50-byte write fails, and deleting the filler database makes room at once.

- [ ] **Step 1: Write the test** `an edit a full device couldn't save survives leaving the document`, with helpers `fillDevice(page)` and `makeRoom(page)` in the same file, and a 30 MB limit (raise it if the app's own data doesn't fit):
  1. Sign in, create two documents, and open the first in a second page of the same context. Wait until everything is synced, then `goOffline`.
  2. Fill the device. Add a line in the first page. Expect the banner `Couldn't save changes on this device. Keep the app open and go online to sync them.`
  3. Open the other document through the list, then come back: the line and the banner are there.
  4. `page.close({ runBeforeUnload: true })` raises a `beforeunload` dialog. Dismiss it; the page is still open.
  5. The second page doesn't show the line. Make room. The banner goes, and the second page shows the line, still offline: it can only have come from the device.
  6. Closing the page now raises no dialog.

- [ ] **Step 2: Run it.** `pnpm --filter @coauthor/web exec playwright test save-again`. Expected: PASS. To see that it can fail, take out Task 2's line in `closeIfUnused` for one run: step 3 must fail.

- [ ] **Step 3: Run it 10 times alongside others.** `pnpm --filter @coauthor/web exec playwright test save-again --repeat-each=10 --fully-parallel`. Expected: 10 passed.

- [ ] **Step 4: Commit** `test(web): a device that is really full (5.16)`

### Task 6: Documents and the final checks

**Files:**

- Modify: `docs/superpowers/specs/2026-12-08-editor-live-design.md` (the two banner rows), `docs/superpowers/specs/2026-12-30-refused-edits-small-fixes-design.md` (its limits and the "never waits" rule point to this design), `docs/superpowers/specs/2026-12-24-refused-edits-design.md` (§2, where it describes unsaved edits), `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (5.16 **Done**; 6.1 gains: Electron stops a window with a `beforeunload` listener from closing without a question, so the desktop app needs its own), `CLAUDE.md` (the list of `attachPersistence`'s interface, only if it names what changed)

- [ ] **Step 1: Update the documents.**
- [ ] **Step 2: Run everything**, the first three beside the tests: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`. Expected: exit 0.
- [ ] **Step 3: Run the browser tests that cover this**, afterwards: `pnpm --filter @coauthor/web exec playwright test save-again refused-edits offline background-upload sync-tabs sign-out sync-status old-tabs --fully-parallel`. Expected: all pass, in the browsers each is set up for.
- [ ] **Step 4: Commit** `docs: 5.16's outcome`
