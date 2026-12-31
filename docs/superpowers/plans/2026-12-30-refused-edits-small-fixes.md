# Refused Edits, Small Fixes (5.3b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the five gaps 5.3 left: an edit another tab couldn't save is kept, stuck edits arrive, and the "Not saved" dialog reads correctly.

**Architecture:** A tab with edits that are neither saved nor on the server holds a shared Web Lock for the document, and other tabs don't reset it meanwhile. Persistence retries its failed read on a timer. The other three are small changes in `apps/web/src/rejected`.

**Tech Stack:** TypeScript, React, Dexie, `y-dexie`, Yjs, Web Locks, Vitest, React Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-30-refused-edits-small-fixes-design.md`

## Global Constraints

- Branch `fix/refused-edits-small-fixes`, from `main` (rebased after pull request 114 merged). Ask before pushing.
- No new dependency, migration, Dexie version or document schema change.
- Exact words: `Saving as a new document` · `Your role was changed to {role}.` · `Your role didn't allow it at the time.`
- Use the terms in `GLOSSARY.md` ("set-aside edits", "role"); none of its _Avoid_ words.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- Only one run at a time may use local Supabase (`live` project, server and database tests, Playwright). `unit` and `packages/editor` tests may run beside it.

Commands, from the repository root:

- editor: `pnpm --filter @coauthor/editor exec vitest run <file>`
- web unit: `pnpm --filter @coauthor/web exec vitest run --project unit <file>`
- web live: `pnpm --filter @coauthor/web exec vitest run --project live <file> -t "<name>"`

## Review Focus

1. Two tabs that both have unsaved edits: one resets, and neither waits forever. (Task 3)
2. The tab with the unsaved edit closes without resetting: the waiting tab resets at its next try. (Task 3)
3. The failed read keeps failing: edits that arrive meanwhile stay in order and are applied once. (Task 1)
4. The role changes while the dialog is open, or nobody is recorded as signed in: the reason follows, and nothing throws. (Task 4)
5. "Save as a new document" fails and is pressed again: it is announced again. (Task 5)

---

### Task 1: Retry the read that lets another tab's edits in

**Files:**

- Modify: `packages/editor/src/persistence.ts` (`forward`, `toCaller`, `detach`, end of `load`)
- Test: `packages/editor/src/persistence.test.ts`, in `describe('replacing')`, which has `open` and `inAnotherTab`

**Interfaces:** none change. New module constant `FORWARD_RETRY_MS = 1000`.

- [ ] **Step 1: Write the failing tests**

```ts
describe("another tab's edits, when the check on them can't read", () => {
  /** Fails the next `times` reads of the content's row. The watch on it has read already. */
  const failReads = (times: number) => {
    const get = db.contents.get.bind(db.contents) as (key: string) => Promise<unknown>;
    let left = times;
    return vi
      .spyOn(db.contents, 'get')
      .mockImplementation(((key: string) =>
        left-- > 0 ? Promise.reject(new Error('disk')) : get(key)) as never);
  };

  it('arrive by themselves, once a read works', async () => {
    const { doc } = await open();
    await inAnotherTab(async (otherTab) => {
      const other = await open(otherTab);
      const reads = failReads(2);
      other.doc.getText('t').insert(0, 'new ');
      await vi.waitFor(() => expect(text(doc)).toBe('new refused'), { timeout: 5000 });
      expect(reads.mock.calls.length).toBeGreaterThanOrEqual(3);
    });
  });

  it('stay in order, and arrive once', async () => {
    const { doc } = await open();
    await inAnotherTab(async (otherTab) => {
      const other = await open(otherTab);
      const reads = failReads(2);
      const received = vi.fn();
      doc.on('update', received);
      other.doc.getText('t').insert(0, 'a');
      await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
      // Tried at once, not after the pause; it fails too.
      other.doc.getText('t').insert(1, 'b');
      await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2), { timeout: 500 });
      await vi.waitFor(() => expect(text(doc)).toBe('abrefused'), { timeout: 5000 });
      expect(received).toHaveBeenCalledTimes(2);
    });
  });

  it('are not read for once the doc has detached', async () => {
    const { handle } = await open();
    await inAnotherTab(async (otherTab) => {
      const other = await open(otherTab);
      const reads = failReads(Infinity);
      other.doc.getText('t').insert(0, 'new ');
      await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
      await handle.detach();
      // Nothing to wait for: the point is that no read follows, and the next was due after 1 s.
      await wait(1200);
      expect(reads).toHaveBeenCalledTimes(1);
    });
  });
});
```

- [ ] **Step 2: Run them.** `… vitest run src/persistence.test.ts -t "check on them can't read"`. Expected: the first two FAIL waiting for the text (the second may instead show the row reads stopping at 2). The third passes already; it guards the timer added next.

- [ ] **Step 3: Implement**

  - One helper replaces both `void forward().catch(() => undefined)` calls. On a rejection, unless detached or a timer is already set, it sets one for `FORWARD_RETRY_MS` that clears itself and calls the helper again.
  - `detach` clears the timer.
  - `toCaller` still calls the helper at once for a new edit.
  - Update the comment that says they wait "for the next time".

- [ ] **Step 4: Run the whole file.** Expected: PASS. Then check that the third test is a real guard: without the `clearTimeout` in `detach` and the `detached` check, it must FAIL. Put them back.

- [ ] **Step 5: Commit** `fix(editor): another tab's edits arrive after a failed read (5.3b)`

---

### Task 2: The lock for unsaved edits

**Files:**

- Create: `apps/web/src/content/unsaved-lock.ts`
- Test: `apps/web/src/content/unsaved-lock.test.ts`

**Interfaces:**

- Produces:

```ts
export type UnsavedLock = {
  /** Holds the lock while `unsaved`; called whenever that may have changed. */
  update(unsaved: boolean): void;
  /** Whether another tab holds it. False while this one does, so two never wait for each other. */
  heldElsewhere(): Promise<boolean>;
};
export function createUnsavedLock(
  locks: Pick<LockManager, 'request' | 'query'> | undefined,
  name: string,
): UnsavedLock;
```

- [ ] **Step 1: Write the failing tests**, with a small fake shared by two `createUnsavedLock` calls, as two tabs. Its `request(name, options, callback)` records the mode and holds the name until the callback's promise settles; its `query()` gives `{ held, pending: [] }`.

| Test                                                                   | Asserts                                                                                                                           |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `another tab sees it while there is something unsaved`                 | `b.heldElsewhere()` is false; after `a.update(true)` true; after `a.update(false)` false again. The mode asked for is `'shared'`. |
| `the tab that holds it does not wait for itself or for another holder` | after `a.update(true)` and `b.update(true)`, both `heldElsewhere()` are false                                                     |
| `asks for it once`                                                     | `a.update(true)` twice makes one request                                                                                          |
| `let go before it is granted, it isn't kept`                           | with a grant that is held back: `update(true)`, `update(false)`, then grant; nothing is held                                      |
| `another document's lock is not this one`                              | a holder under another name gives false                                                                                           |
| `without Web Locks nothing is held elsewhere`                          | `createUnsavedLock(undefined, 'x')`: `update(true)` doesn't throw, `heldElsewhere()` is false                                     |
| `a request that fails is only a warning`                               | `request` rejects: one `console.warn`, no unhandled rejection                                                                     |

- [ ] **Step 2: Run them.** Expected: FAIL, the module doesn't exist.

- [ ] **Step 3: Implement.** Ask for the lock as `holdOpenLock` in `content-manager.ts` does: `mode: 'shared'`, held by a promise whose resolver may be called before the grant. `heldElsewhere` answers false at once while `update(true)` stands, and otherwise looks for `name` in `(await locks.query()).held`.

- [ ] **Step 4: Run them.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): a lock for edits that are saved nowhere (5.3b)`

---

### Task 3: The tab with the unsaved edit does the reset

**Files:**

- Modify: `apps/web/src/content/reset-refused.ts`, `apps/web/src/content/content-manager.ts`
- Test: `apps/web/src/content/reset-refused.test.ts`, `apps/web/src/content/content-manager.live.test.ts`

**Interfaces:**

- Consumes: `createUnsavedLock` (Task 2).
- Produces: `ResetOptions` gains `unsavedElsewhere: () => Promise<boolean>` and `commentsUnsaved: () => boolean` (this tab's comments are neither saved nor on the server, and the server may still take them). `createContentManager`'s `locks` becomes `Pick<LockManager, 'request' | 'query'>`; so do `managerFor`'s option and `watchLocks`' fake in the live test, whose `query` gives the names in `held`.

- [ ] **Step 1: Write the failing unit tests** in `reset-refused.test.ts`. The `reset` helper's default is `unsavedElsewhere: () => Promise.resolve(false)`.

```ts
test('waits while another tab has edits it could not save', async () => {
  const { server, session } = await refusedWords();
  const fetchServer = vi.fn(() => Promise.resolve(fetched(server.content)));
  await expectUnchanged(async () => {
    const unsavedElsewhere = () => Promise.resolve(true);
    expect(await reset(session, server.content, { fetchServer, unsavedElsewhere })).toBe('failed');
  });
  expect(fetchServer).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

test("stops when another tab can't save an edit during the fetch", async () => {
  const { server, session } = await refusedWords();
  let elsewhere = false;
  await expectUnchanged(async () => {
    const outcome = await reset(session, server.content, {
      unsavedElsewhere: () => Promise.resolve(elsewhere),
      fetchServer: () => {
        elsewhere = true;
        return Promise.resolve(fetched(server.content));
      },
    });
    expect(outcome).toBe('failed');
  });
  expect(warn).not.toHaveBeenCalled();
});
```

```ts
test.each([
  ['commenter', 'failed'],
  ['viewer', 'reset'],
] as const)('comments saved nowhere, as a %s: %s', async (role, outcome) => {
  await setRole(role);
  const { server, session } = await refusedWords();
  expect(await reset(session, server.content, { commentsUnsaved: () => true })).toBe(outcome);
});
```

- [ ] **Step 2: Run them.** Expected: the two tests and the commenter's case FAIL with `'reset'` instead of `'failed'`.

- [ ] **Step 3: Implement in `resetOnce`.** Return `'failed'`, without a warning, when `await unsavedElsewhere()` is true: once after the check that another tab has reset it already, before `fetchServer`; and once more just before the threads are settled. The same two checks cover `commentsUnsaved()`, for a content reset while the user may still comment. Say in a comment why it is `'failed'` and not `'not-now'`: only `'failed'` is tried again.

- [ ] **Step 4: Run the file.** Expected: PASS.

- [ ] **Step 5: Write the failing live tests** in `content-manager.live.test.ts`.

  Beside the existing tests for `unsavedDocuments`, with `watchLocks`, where `name` is `coauthor-unsaved:${db.name}:${documentId}`:

  - `an edit that failed to save holds a lock until the server has it`: set up as `an edit that failed to save is listed until the server has it`. `held` lacks `name` before the edit, has it after, and lacks it once the restarted server has the edit.
  - `the lock goes when the document closes`: set up as `… is gone from the list once its document closes`. `held` has `name`, and after `lease.release()` doesn't.

  Beside `another tab reopens too`, with a helper that sets up two tabs on `sharedDocument` as that test does (the cleanup order included), both with `resetRetryMs: 50`. The second tab's `locks` are Node's own, with `query` wrapped in `vi.fn`. In the first tab, "refused" is saved and has reached the second. Then the next save fails once (`vi.spyOn(db.table('$contents.doc_updates'), 'add').mockRejectedValueOnce(...)`), "unsaved" is written, and `unsavedDocuments()` lists the document. Then the role is lowered to viewer.

```ts
test("the copy has an edit that another tab couldn't save", async () => {
  const { db, documentId, first, second } = await twoTabsOneUnsaved();
  // The tab without the edit gets there first, and either waits or, wrongly, resets.
  second.manager.resume(other.id);
  await vi.waitFor(
    () => {
      expect(second.query.mock.calls.length + second.heard.mock.calls.length).toBeGreaterThan(0);
    },
    { timeout: 10_000 },
  );
  first.manager.resume(other.id);
  await untilHeard(first.heard);
  await untilHeard(second.heard);

  const records = await db.refusedEdits.toArray();
  expect(records).toHaveLength(1);
  const copy = decodeCopy(records[0]?.copy ?? new Uint8Array());
  expect(copy.getXmlFragment(CONTENT_FIELD).toJSON()).toContain('unsaved');
  for (const { manager } of [first, second]) {
    expect(paragraphs(await reopen(manager, documentId, other))).toEqual(['kept']);
  }
});

test('once the tab with the edit has closed, the other resets', async () => {
  const { db, first, second } = await twoTabsOneUnsaved();
  second.manager.resume(other.id);
  await vi.waitFor(() => expect(second.query).toHaveBeenCalled(), { timeout: 10_000 });
  expect(second.heard).not.toHaveBeenCalled();
  first.manager.closeAll();
  await untilHeard(second.heard);
  expect(await db.refusedEdits.count()).toBe(1);
});

test('two tabs that both have such edits do not wait for each other', async () => {
  const { db, first, second } = await twoTabsOneUnsaved({ bothUnsaved: true });
  first.manager.resume(other.id);
  second.manager.resume(other.id);
  await untilHeard(first.heard);
  await untilHeard(second.heard);
  expect(await db.refusedEdits.count()).toBe(1);
});
```

And one for the comments: `a commenter's comment that couldn't be saved outlasts the reset`. On `sharedDocument` with `resetRetryMs: 50`: write "refused", make the next save fail once, `remark(lease, other, 'mine')`, lower to commenter, hold back `doc:${documentId}:comments` on the server, and resume. Once the role is known and the content has synced, the document hasn't reset. After letting go, `untilHeard`; reopened, its comments still have "mine".

- [ ] **Step 6: Run them** (`pnpm supabase start` first). Expected: the lock tests FAIL because `held` lacks the name; the first two-tab test FAILS because the copy lacks "unsaved"; the second FAILS because `query` is never called. The third passes already and guards against a deadlock.

- [ ] **Step 7: Implement in `content-manager.ts`**

  - `Entry` gains `readonly unsavedLock: UnsavedLock`, made in `openEntry` with the name above.
  - Call `entry.unsavedLock.update(hasUnsaved(entry))` wherever `notifyUnsaved` is called for an open entry: on a failed save, and in the connection's subscriber when `saveFailed`. Put the two calls in one function that takes the entry, so they can't drift apart.
  - `closeEntry` calls `update(false)`, whatever `hasUnsaved` says by then.
  - `resetDoc` passes `unsavedElsewhere: () => entry.unsavedLock.heldElsewhere()`, and `commentsUnsaved`: the comments' save failed, the server lacks some of them, and it hasn't refused their connection.
  - Note in the comment on the lock that it covers both docs because replacing one closes both in every tab.

- [ ] **Step 8: Run** both files in full, one after the other. Expected: PASS. Check the third two-tab test: make `heldElsewhere` ignore this tab's own hold, and it must FAIL by timeout. Put it back.

- [ ] **Step 9: Run the three two-tab tests 10 times** (`--repeats` isn't a Vitest flag here: use `test(name, { repeats: 9 }, …)` for the run, and take it out again). Expected: PASS every time.

- [ ] **Step 10: Commit** `fix(web): the tab with an unsaved edit resets the document (5.3b)`

---

### Task 4: Why a rename was refused

**Files:**

- Modify: `apps/web/src/editor/use-own-role.ts`, `apps/web/src/rejected/rejected-words.ts`, `apps/web/src/rejected/use-rejected-changes.ts`
- Test: `rejected-words.test.ts`, `use-rejected-changes.test.tsx`, `NotSavedDialog.test.tsx` in `apps/web/src/rejected`; `apps/web/e2e/rejected-changes.e2e.ts` (line 139 expects the old words)

**Interfaces:**

- Produces: `readOwnRole(db: LocalDatabase, documentId: Uuid, userId: Uuid): Promise<Role | null>`, taken out of `useOwnRole`, which calls it. Its doc comment keeps saying this is the one place to change for V2.
- Produces: `wordsFor(change: RejectedChange, name: string, role: Role | null): RejectedWords[]`, where `role` is the user's own on this device now.

- [ ] **Step 1: Write the failing tests**

  - `rejected-words.test.ts`: `test.each` for a rename refused as `forbidden`: `viewer` → `Your role was changed to viewer.`; `commenter` → `Your role was changed to commenter.`; `editor`, `owner` and `null` → `Your role didn't allow it at the time.` The other cases pass `'viewer'` and keep their words, which shows that only the rename follows the role. Replace the old sentence in the two places that expect it.
  - `use-rejected-changes.test.tsx`: `a rename's reason follows the role`. With `bindUser` and `putGrant(…, 'viewer')`, the hook gives the viewer sentence; after `putGrant(…, 'editor')`, `waitFor` the other. With no user recorded, it gives the other sentence too.
  - `NotSavedDialog.test.tsx`, `lists each change with its reason`: grant the user `viewer` first, and expect `Your role was changed to viewer.`

- [ ] **Step 2: Run the three files.** Expected: FAIL with `You can no longer edit this document.`

- [ ] **Step 3: Implement.** `readRejectedChanges` reads `signedInUserId(db)` (from `@coauthor/sync`) and then `readOwnRole`, or uses `null` without a user, inside the same live query, so the words follow the role. `wordsFor` uses `role` only for the rename's `forbidden`.

- [ ] **Step 4: Run** the three files and `use-own-role.test.tsx`. Expected: PASS.

- [ ] **Step 5: Commit** `fix(web): a refused rename names the role it was refused for (5.3b)`

---

### Task 5: The set-aside line: saving is announced, and one full stop

**Files:**

- Modify: `apps/web/src/rejected/SetAsideItem.tsx`, `apps/web/src/rejected/NotSavedDialog.tsx`
- Test: `apps/web/src/rejected/NotSavedDialog.test.tsx`, in `describe('refused edits')`

**Interfaces:**

- Produces: `SetAsideItem` gains the prop `announceHere: (text: string) => void`, which speaks only in the dialog. `NotSavedDialog` passes its own `announceHere`. The existing `announce` prop (`say`) also speaks after the dialog has closed, which would be too late for this.

- [ ] **Step 1: Write the failing tests**

```ts
test('a screen reader hears that it is saving, each time', async () => {
  await keep();
  const answer = holdAnswer();
  const dialog = await open(documentId);
  const status = within(dialog).getByRole('status');
  fireEvent.click(button(SAVE));
  await waitFor(() => {
    expect(status.textContent).toBe('Saving as a new document');
  });
  // Only here: the app's own announcements would come after the dialog.
  expect(announce).not.toHaveBeenCalled();

  answer(null, { message: 'down' });
  await screen.findByRole('alert');
  fireEvent.click(button(SAVE));
  // Emptied first, so that the same words are read again.
  expect(status.textContent).toBe('');
  await waitFor(() => {
    expect(status.textContent).toBe('Saving as a new document');
  });
});

test.each([
  ['Jan 14, 3:05 p.m.', 'Set aside Jan 14, 3:05 p.m.'],
  ['Jan 14, 3:05 PM', 'Set aside Jan 14, 3:05 PM.'],
])('the date line ends in one full stop: %s', async (when, words) => {
  vi.mocked(shortDateTime).mockReturnValue(when);
  await keep('older');
  await keep('newer');
  await open(documentId);
  for (const [, why] of lines()) expect(why).toBe(`Your role was changed to viewer. ${words}`);
});
```

`short-date` is mocked with `vi.mock('../sharing/short-date', { spy: true })`, as `save-set-aside` is. In the existing `%s, saving is disabled and says why`, after pressing Save, also expect the status to stay empty. What is announced shows 100 ms later, so wait 150 ms first, inside `act`, with a comment saying there is nothing to wait for.

- [ ] **Step 2: Run the file.** Expected: the first FAILS with an empty status, and the `p.m.` case with `p.m..`. The `PM` case passes already.

- [ ] **Step 3: Implement.** Call `announceHere('Saving as a new document')` in `save`, after the guard that returns early. Add the full stop only when the date doesn't end in one.

- [ ] **Step 4: Run the file.** Expected: PASS.

- [ ] **Step 5: Commit** `fix(web): the Not saved dialog says when it saves, and ends in one full stop (5.3b)`

---

### Task 6: Documents and the full checks

**Files:**

- Modify: `docs/superpowers/specs/2026-12-24-refused-edits-design.md` (§2 "Two tabs", §5), `docs/superpowers/specs/2026-12-16-rejected-changes-design.md` (the dialog sketch and the `forbidden` row), `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (5.3b)

- [ ] **Step 1: Update the documents.** The two designs get the new behaviour and words, with a link to this task's design. The slice plan's 5.3b row gets **Done** with the date, what changed in one or two sentences, the design's link, and as **Left**: two tabs that both have unsaved edits, and an edit that fails to save during the swap itself; both point to 5.16.

- [ ] **Step 2: Run the checks.** `pnpm typecheck`, `pnpm lint` and `pnpm format:check` side by side, then `pnpm test`. Expected: all pass, with no new warnings.

- [ ] **Step 3: Run the browser tests that cover this flow,** after `pnpm test` has ended: `pnpm --filter @coauthor/web exec playwright test refused-edits rejected-changes`. Expected: PASS (both run in Chromium only). Then the changed test in `rejected-changes` 10 times, alongside others: `--repeat-each=10 --fully-parallel`.

- [ ] **Step 4: Commit** `docs: 5.3b's outcome`

- [ ] **Step 5: Report** what was built, the files, the tests, and that there is no migration to push.
