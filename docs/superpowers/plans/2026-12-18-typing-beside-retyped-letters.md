# Typing beside retyped letters (4.10d) Implementation Plan

> **Superseded (maintainer, 2026-12-18).** Built as written, then measured: one copy per letter made large pastes take seconds. The behaviour stays as it was; only the tests and docs landed. See the design's Outcome and Measurements.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A letter someone types among letters being retyped (4.10c) lands where they typed it or one letter off, never outside the run.

**Architecture:** `retypeIn` in `packages/editor/src/text-recording.ts` stops joining kept letters into one copy: each character gets its own copy inserted just before it, then that old character is deleted, last first. Nothing else in the recording changes.

**Tech Stack:** TypeScript, Yjs, Tiptap (`@tiptap/y-tiptap`), Vitest with jsdom.

**Spec:** `docs/superpowers/specs/2026-12-18-typing-beside-retyped-letters-design.md`

## Global Constraints

- Branch `fix/typing-beside-retyped-letters` (already created from `main`). Never commit to `main`.
- No new dependency, migration or content schema change; `CONTENT_SCHEMA_VERSION` stays as it is. If one turns out to be needed, stop and ask.
- Only `packages/editor/src/text-recording.ts`, its tests in `apps/web/src/editor/`, and the slice plan's 4.10d row change.
- The retype stays one transaction with the binding's origin (`ySyncPluginKey`), its `addToHistory`, inside `binding.mux`: one undo step with the edit.
- Done when `pnpm typecheck && pnpm lint && pnpm test` pass.

## Review Focus

1. **An emoji or other character outside the Basic Multilingual Plane among the kept letters:** it is retyped whole, never as U+FFFD. Test in Task 1, Step 1.
2. **A long kept run (a paste that shares a long start with what it replaces):** typing stays about as fast as replacing. The existing test "of a long paragraph of many pieces costs about what replacing it does" guards it; it must still pass unchanged.
3. **Kept letters with different formatting side by side** ("**br**a"): each keeps its own formatting. The existing formatting tests plus the new emoji test cover it; no new test.
4. **Typing just before or just after the run** (the edge gaps): either order, as 4.10c accepted. The rewritten existing test covers both client-ID orders.
5. **Undo after typing over, with another device's letter inside the run:** both devices still match. Test in Task 1, Step 1.

---

### Task 1: One copy per character

**Files:**

- Modify: `packages/editor/src/text-recording.ts` (`retypeIn`, about lines 277–321; the doc comment on `retype` at about 230)
- Test: `apps/web/src/editor/comment-tracking.test.ts` (the `typed over` describe, about line 426)
- Test: `apps/web/src/editor/text-recording.test.ts` (the `typing over text` describe, about line 169)
- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (the 4.10d row)

**Interfaces:**

- Consumes: in tests, `clientIds` (module-level in `comment-tracking.test.ts`; set it before `online()` to choose each device's Yjs client ID), `online`, `pairOf`, `syncAll`, `send`, `newUndoStep`, and the `typeOver` helper inside each describe.
- Produces: nothing exported. `retypeIn(text: Y.Text, pieces: ReadonlyMap<Y.Item, { offset: number; length: number }>): void` keeps its signature.

- [ ] **Step 1: Write the failing tests**

In `comment-tracking.test.ts`, inside `describe('typed over', …)`:

```ts
// A, by typing over "brave new" with "brand new", retypes the kept "bra"; B, apart, types "Z" into it.
test.each(
  [
    { gap: 'b|r', at: 'rave', allowed: /Hello (bZra|brZa)nd new world/ },
    { gap: 'r|a', at: 'ave', allowed: /Hello (brZa|braZ)nd new world/ },
  ].flatMap((each) => [
    { ...each, ids: [1, 2] },
    { ...each, ids: [2, 1] },
  ]),
)(
  'a letter typed into the retyped letters at $gap stays in them (client IDs $ids)',
  ({ at, allowed, ids }) => {
    clientIds = ids;
    const [a, b] = pairOf(online(2));
    typeOver(a, 'brave new', 'brand new');
    b.editor.commands.insertContentAt(b.find(at).from, 'Z');
    syncAll([a, b]);
    const [one, two] = [a, b].map((on) => on.editor.getText({ blockSeparator: '|' }));
    expect(one).toBe(two);
    expect(one).toMatch(allowed);
  },
);

test('undoing the typing over, with a letter typed into the retyped ones, leaves both the same', () => {
  const [a, b] = pairOf(online(2));
  typeOver(a, 'brave new', 'brand new');
  b.editor.commands.insertContentAt(b.find('rave').from, 'Z');
  syncAll([a, b]);
  a.editor.commands.undo();
  syncAll([a, b]);
  const [one, two] = [a, b].map((on) => on.editor.getText({ blockSeparator: '|' }));
  expect(one).toBe(two);
  expect(one).toContain('Z');
});
```

Rewrite the existing `'while another device types beside the kept letter, both agree ($first syncs first)'` test to vary client IDs instead: `test.each([{ ids: [1, 2] }, { ids: [2, 1] }])('… (client IDs $ids)', …)`, setting `clientIds = ids` before `online(2)` and always syncing with `syncAll`. Which device syncs first never changes a Yjs result; which has the lower client ID does. Keep its assertions.

In `text-recording.test.ts`, inside `describe('typing over text', …)`:

```ts
test('types a kept emoji again whole, and the docs still match', () => {
  const on = open('<p>Hello 🙂brave new</p>');
  typeOver(on, '🙂brave', '🙂bold'); // keeps "🙂b"
  const text = on.editor.getText();
  expect(text).toContain('Hello 🙂bold new');
  expect(text).not.toContain('\uFFFD');
  const other = open();
  send('content', on, other);
  expect(other.editor.getHTML()).toBe(on.editor.getHTML());
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --filter @coauthor/web test -- comment-tracking text-recording`
Expected: the `b|r` cases FAIL with "Hello braZnd new world" in both client-ID orders (today's joined copy puts Z after the whole run). The `r|a` cases may already pass, since after the whole run is one letter off there; they guard Step 3. So may the emoji test, since today's single copy never splits the emoji.

- [ ] **Step 3: Change `retypeIn`**

Keep the one pass over the text that finds each piece's index and formatting, but stop joining pieces: split each piece's letters into characters by code point (`for (const character of letters)`, or `Array.from`), each with its own index (advance by `character.length`) and that piece's attributes. Then, from the last character to the first: `text.insert(index, character, attributes)`, then `text.delete(index + character.length, character.length)`. Update the doc comments on `retype` and `retypeIn` to say each character is copied on its own, just before itself, and why: a letter typed beside an old letter then lands beside its copy, at most one letter off, while a joined copy pushes it past the whole run. Remove `sameAttributes` if nothing else uses it.

- [ ] **Step 4: Run the tests again**

Run: `pnpm --filter @coauthor/web test -- comment-tracking text-recording comment-random`
Expected: PASS, including the existing "is one undo step", the formatting tests, "of a long paragraph of many pieces costs about what replacing it does" (per-character retyping of 10,000 letters measured about 48 ms in raw Yjs against 13 ms for one copy; the test allows 3× replacing + 50 ms), and the random-run tests.

- [ ] **Step 5: Update the slice plan**

In the 4.10d row of `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`, add after the scope: `Design: docs/superpowers/specs/2026-12-18-typing-beside-retyped-letters-design.md. **Built 2026-12-18:** each kept letter is typed again on its own, so a letter typed among them lands where it was typed or one letter off (maintainer, 2026-12-18). Not the same change as 4.10e after all: formatting a single kept letter at the same moment can still be lost.`

- [ ] **Step 6: Run the definition of done**

Run: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test` (local Supabase running for `packages/db-tests`).
Expected: all pass, no new lint warnings.

- [ ] **Step 7: Commit**

```bash
git add packages/editor/src/text-recording.ts apps/web/src/editor/comment-tracking.test.ts apps/web/src/editor/text-recording.test.ts docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md
git commit -m "fix(editor): a letter typed among retyped letters stays among them"
```
