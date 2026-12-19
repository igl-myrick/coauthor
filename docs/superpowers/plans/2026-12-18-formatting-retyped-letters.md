# Formatting retyped letters (4.10e) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Typing over text that the binding partly kept merges with edits made at the same moment exactly as a plain replace does.

**Architecture:** `TextRecording` in `packages/editor/src/text-recording.ts` already re-types the letters the y-tiptap binding kept. It changes what it re-types and where. In each `Y.Text`, it takes the whole stretch the edit wrote: the kept letters plus the letters this edit just typed next to them. It deletes that stretch and inserts it again after the deleted letters, in one `applyDelta`, with each piece's formatting. A permanent Chromium guard checks that a large paste stays fast.

**Tech Stack:** TypeScript, Yjs 13.6, Tiptap/y-tiptap, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-formatting-retyped-letters-design.md`

## Global Constraints

- No dependency, migration or content schema change. `CONTENT_SCHEMA_VERSION` stays as it is.
- Re-typing stays one transaction, with the `ySyncPluginKey` origin and `addToHistory` from the sync state, inside `binding.mux`. It stays one undo step with the edit.
- Letters ProseMirror kept are never re-typed.
- Definition of done: `pnpm typecheck && pnpm lint && pnpm test`, plus the new Chromium guard passing.
- Branch `fix/formatting-retyped-letters`, from `main` after #69.

## Review Focus

1. **Formatting that changes inside the stretch.** The text is "**bra**ve new" (bold, then plain) and someone types "brand new" over it. Expected: the copy keeps "bra" bold and the rest plain, and no bold leaks onto " world". This is pinned by a new test in Task 1.
2. **Own letters merged into one Yjs item across the edit.** Yjs joins adjacent items from one client, so an item may hold letters typed earlier and letters from this edit. Only the letters at `clock >= clockBefore` count as new. This is pinned by a test in Task 1 that types next to text the same device typed just before.
3. **Two places typed over in one text in one transaction.** ProseMirror-kept letters between them must not be re-typed. Each stretch is its own region, and the existing "records no move" tests cover the letters between.
4. **Undo after a concurrent letter.** Undo still brings back the phrase and its thread. This is the existing 4.10d undo test.
5. **Large pastes.** These are covered by the Task 2 guard.

---

### Task 1: Re-type the whole stretch, after the deleted letters

**Files:**

- Modify: `packages/editor/src/text-recording.ts`. Change `retype` and `retypeIn` (about lines 230–321) and the call in `update` (about line 120).
- Test: `apps/web/src/editor/comment-tracking.test.ts`. Change the `describe('typed over')` block, about lines 426–568.
- Test: `apps/web/src/editor/text-recording.test.ts`

**Interfaces:**

- Produces:
  - `retype(state: EditorState, runs: readonly LetterRun[], ownClient: number, clockBefore: number): boolean`
  - `retypeIn(text: Y.Text, pieces: ReadonlyMap<Y.Item, { offset: number; length: number }>, isNew: (client: number, clock: number) => boolean): void`
  - Both stay module-private. Nothing else changes shape.

- [ ] **Step 1: Write the failing tests.** All of them go in `comment-tracking.test.ts`, `describe('typed over')`, and set `clientIds = ids` before `online(2)`, as the existing ones do.
  - **Bold "brave".** `test.each([{ ids: [1, 2] }, { ids: [2, 1] }])('formatting the kept letters while they are typed over comes out like a replace (client IDs $ids)', …)`:
    - a: `typeOver(a, 'brave new', 'bold')`.
    - b, apart: select `b.find('brave')` and run `toggleBold()`.
    - `syncAll`.
    - Both devices give the same `getHTML()`, which contains `Hello bold world` with no `<strong>`.
  - **Bold "new".** `test.each(...)('formatting the end of the phrase while it is typed over makes the replacement all bold or none (client IDs $ids)', …)`:
    - a: `typeOver(a, 'brave new', 'snow')`.
    - b: bold `b.find('new')`.
    - Both devices' HTML match and contain one of `Hello <strong>snow</strong> world` or `Hello snow world`.
  - **Formatting inside the stretch** (Review Focus 1). In `text-recording.test.ts`: `'typing over letters with formatting that changes keeps each part's formatting'`.
    - Content `<p>Hello <strong>bra</strong>ve new world</p>`. Type "brand new" over "brave new".
    - HTML is `<p>Hello <strong>bra</strong>nd new world</p>`, the same on a second editor.
    - Expect `nd` plain. ProseMirror carries the marks of the text the insert replaced, so pin whatever ProseMirror's own state shows: the Yjs side must match it.
  - **Own letters merged across the edit** (Review Focus 2). In `text-recording.test.ts`: `'typing over just after letters typed on this device keeps those'`.
    - Insert "Hey " at the start of "Hello brave new", undo-step boundary, then type "bold" over "brave new".
    - Text is "Hey Hello bold", followed by whatever followed "brave new". The matching second editor and no recorded move on "Hey " are checked as in the existing "records no move" tests.
  - **Update the existing 4.10d tests to the plain-replace results.** These come from Yjs-only checks and hold in both orders:
    - "beside the kept letter": `expect(one).toBe(…)` with `'First line|Hello YXbold world|Last line'`. Comment: as a replace, both go before the replacement.
    - "inside the retyped letters", at both `b|r` and `r|a`: `toContain('Hello Zbrand new world')`. Rename it `'a letter typed inside the typed-over letters goes before the replacement, as with a replace (gap $gap, client IDs $ids)'`, and rewrite its comment: 4.10e re-types the whole replacement after the deleted letters.
    - The undo test keeps `'First line|Hello bZrave new world|Last line'` and `['bZrave new','bZrave new']`. If the new code gives another result, record it as a ruling. The pass condition is that the phrase comes back with its thread and both devices match.

- [ ] **Step 2: Run them and watch them fail**

Run (in `apps/web`): `pnpm exec vitest run --project unit src/editor/comment-tracking.test.ts src/editor/text-recording.test.ts`
Expected:

- FAIL: the "bold brave" test fails in one ID order (`<strong>b</strong>old`), and the updated 4.10d tests fail ("braZnd", "YbXold" and the like).
- The two new `text-recording` tests may already pass. Note it: they guard Task 1's change rather than reproduce a bug.

- [ ] **Step 3: Implement.** In `retypeIn`, walk the text once, as now, keeping the formatting in effect. A letter counts if it is part of a `piece` (kept by the binding), or if `isNew(item.id.client, item.id.clock + k)`, letter by letter.
  - **Regions.** A region is a maximal stretch of counted letters next to each other. Deleted items and `ContentFormat` items don't break a region; any other letter does. Keep only regions with at least one kept letter.
  - **Segments.** Within a region, split into segments by formatting.
  - **Writing each region.** Go last region first, with one `text.applyDelta([{ retain: start }, { delete: length }, ...segments.map(({ text, attributes }) => ({ insert: text, attributes }))])`.
  - **Explicit nulls.** Each segment's `attributes` sets `null` for every key that is active anywhere in the region, or in effect just before it, and absent from the segment. Otherwise Yjs carries the formatting before the region onto the insert.
  - **The call.** `retype` passes `isNew = (client, clock) => client === ownClient && clock >= clockBefore`. `update` calls `retype(view.state, keptByBinding(…), doc.clientID, this.clock)`.
  - **The doc comment.** Rewrite `retype`'s doc comment: the copy goes after the deleted letters, as the binding's own delete-then-insert does, so the edit merges like a plain replace.

- [ ] **Step 4: Run and watch them pass**

Run (in `apps/web`): `pnpm exec vitest run --project unit src/editor/comment-tracking.test.ts src/editor/text-recording.test.ts`
Expected: PASS, including the speed test "of a long paragraph of many pieces costs about what replacing it does", the emoji test and "keeps marks with attributes on the kept letters".

- [ ] **Step 5: Commit**

```bash
git add packages/editor/src/text-recording.ts apps/web/src/editor/comment-tracking.test.ts apps/web/src/editor/text-recording.test.ts
git commit -m "fix(editor): typing over merges like a replace (4.10e)"
```

### Task 2: Paste guard in Chromium

**Files:**

- Create: `apps/web/e2e/paste-typing.e2e.ts`
- Modify: `apps/web/playwright.config.ts`. Add `'paste-typing.e2e.ts'` to the `chromium` project's `testMatch`.

**Interfaces:**

- Consumes: `createDocument`, `editorOf` and `signIn` from `./app`, and `readUsers` from `./users`, as the 4.10d measurement did.

- [ ] **Step 1: Write the guard**
  - **Base.** It starts from the 4.10d throwaway: `C:\Users\Indy\AppData\Local\Temp\claude\s\642701662660\scratchpad\paste-measure.e2e.ts`. If the scratchpad is gone, the test is described fully here.
  - **Drop:** the thread placement, the dynamic imports and `THREADS`/`VARIANT`.
  - **Keep:**
    - the seeded essay: 40 paragraphs of at least 2,000 characters;
    - `revised` (a 7-letter change mid-paragraph) and the upper-case `different` set;
    - the paste through a `ClipboardEvent` after `selectAll`;
    - `work` measured to the next `MessageChannel` tick.
  - **Name:** `test('select all and paste over a 20-page essay stays about as fast as pasting new text', …)`, with `test.setTimeout(120_000)`.
  - **Runs:** five rounds of different, revised and identical.
  - **Assertions:**
    - each paste's text equals what was pasted (`ok`);
    - `median(revised.work)` and `median(identical.work)` are each `≤ 2 * median(different.work) + 16`;
    - the HTML is over 75,000 characters.
  - **Logging:** the medians, with `console.log`.

- [ ] **Step 2: Check the guard can fail.** Temporarily add a 200 ms busy-wait inside `retype`'s transaction. Do not commit it.

Run (in `apps/web`, local Supabase up): `pnpm exec playwright test --project=chromium e2e/paste-typing.e2e.ts`
Expected: FAIL on the revised or identical median. Then remove the busy-wait.

- [ ] **Step 3: Run it for real**

Run: `pnpm exec playwright test --project=chromium e2e/paste-typing.e2e.ts`
Expected: PASS. The logged medians should be near 4.10d's old code (40–64 ms revised, 20–25 ms identical, against a 40–80 ms baseline). Put the figures in the ledger.

- [ ] **Step 4: Commit**

```bash
git add apps/web/e2e/paste-typing.e2e.ts apps/web/playwright.config.ts
git commit -m "test(web): guard large pastes over text the binding keeps (4.10e)"
```

### Task 3: Docs

**Files:**

- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`, rows 4.10d and 4.10e.
- Modify: `docs/superpowers/specs/2026-12-16-comments-design.md`, the known limits, about line 152.
- Modify: `docs/superpowers/specs/2026-12-18-typing-beside-retyped-letters-design.md`
- Add: this plan and the 4.10e design. Commit them here if not yet committed.

- [ ] **Step 1: Edit the docs.**
  - **Slice plan, 4.10e row:** "Done 2026-12-18". Re-typing now writes the edit's whole replacement after the deleted letters, so typing over merges exactly like a plain replace: 0 of 184 Yjs checks differ, against 113 before. Add the paste guard's figures and a link to the design.
  - **Slice plan, 4.10d row:** add that 4.10e changed where the letter goes: to the edge of the replacement.
  - **Comments design:** replace the "typing inside the retyped letters" and "Left for 4.10e" sentences with one line. Typing over merges with others' edits as a plain replace in Yjs: a letter typed inside goes to an edge of the replacement, and formatting that reaches the end of the replaced text makes the replacement all bold or none, by client ID. Link the 4.10e design.
  - **4.10d design:** add an "Outcome changed by 4.10e (2026-12-18)" line at the top.

- [ ] **Step 2: Full check**

Run: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`
Expected: all pass. `pnpm test` needs `pnpm supabase start`.

- [ ] **Step 3: Commit**

```bash
git add docs/
git commit -m "docs: 4.10e design, plan and outcome"
```
