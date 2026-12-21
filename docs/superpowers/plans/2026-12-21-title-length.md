# Title length (4.11a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Titles are limited to 500 code points, as the database counts, and are only ever cut between whole characters.

**Architecture:** `packages/shared` gains `MAX_TITLE_LENGTH` and `limitTitle`, which cuts on grapheme boundaries with `Intl.Segmenter`. The title field and `copyTitle` use it; the field drops `maxLength` and waits for input-method composition to end before cutting.

**Tech Stack:** TypeScript, `Intl.Segmenter`, React, Vitest + React Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-21-title-length-design.md`

## Global Constraints

- The limit: 500 code points (`documents.title`: `check (char_length(title) <= 500)`).
- A cut never splits a grapheme (`Intl.Segmenter(undefined, { granularity: 'grapheme' })`).
- No dependency, no migration, no Dexie version, no content schema change.
- Branch `fix/title-length` (exists, holds the design commit). Done = `pnpm typecheck && pnpm lint && pnpm test`.

## Review Focus

1. **Composition confirmed past the limit** → the confirmed text is cut to whole characters at once. Pinned in Task 2 (`cuts what composition confirmed`).
2. **Blur while still composing over the limit** → the stored title is never over 500 code points. Pinned in Task 2 (`never stores more than the limit, even mid-composition`).
3. **A title already at 500 code points of emoji, from a copy or another device, then one more keystroke** → the title is kept whole and the extra character isn't added. Pinned in Task 2 (`a full title of emoji keeps every one`).
4. **A pasted title made only of joined emoji** → only whole families are kept. Pinned in Task 1 (`drops a joined emoji whole`).
5. **A copy of a long emoji title** → "Copy of …" ends on a whole emoji. Pinned in Task 3 (`copyTitle drops a joined emoji whole`).

---

### Task 1: `limitTitle` (`packages/shared`)

**Files:**

- Create: `packages/shared/src/title.ts`, `packages/shared/src/title.test.ts`
- Modify: `packages/shared/src/index.ts` (`export * from './title';`)

**Interfaces:**

- Produces: `MAX_TITLE_LENGTH = 500`; `limitTitle(title: string): string`.

- [ ] **Step 1: Write the failing tests** in `title.test.ts`:

```ts
const FAMILY = '👨‍👩‍👧'; // 5 code points
const codePoints = (s: string) => [...s].length;

test('a title within the limit is unchanged, counted in code points', () => {
  expect(limitTitle('Plan')).toBe('Plan');
  const emoji = '😀'.repeat(300); // 600 UTF-16 units, 300 code points
  expect(limitTitle(emoji)).toBe(emoji);
});
test('cuts to 500 code points', () => {
  expect(limitTitle('x'.repeat(501))).toBe('x'.repeat(500));
});
test('drops an emoji whole', () => {
  expect(limitTitle('x'.repeat(499) + '😀😀')).toBe('x'.repeat(499) + '😀');
});
test('drops a joined emoji whole', () => {
  expect(limitTitle('x'.repeat(497) + FAMILY)).toBe('x'.repeat(497));
  const families = FAMILY.repeat(101); // 505 code points
  expect(limitTitle(families)).toBe(FAMILY.repeat(100));
});
test('drops a flag whole', () => {
  expect(limitTitle('x'.repeat(499) + '🇫🇷')).toBe('x'.repeat(499));
});
test('drops a letter with its accent whole', () => {
  expect(limitTitle('x'.repeat(499) + 'e\u0301')).toBe('x'.repeat(499));
});
test('is never over the limit', () => {
  for (const tail of ['😀', FAMILY, '🇫🇷', 'e\u0301', 'ab']) {
    expect(codePoints(limitTitle('x'.repeat(498) + tail.repeat(3)))).toBeLessThanOrEqual(500);
  }
});
```

- [ ] **Step 2: Run to see them fail.** Run: `pnpm --filter @coauthor/shared test -- title` · Expected: FAIL, `./title` not found.
- [ ] **Step 3: Implement** in `title.ts`. Return `title` when its code-point count is within the limit. Otherwise add graphemes from a module-level `Intl.Segmenter(undefined, { granularity: 'grapheme' })` while the running code-point count stays ≤ 500. Comment `MAX_TITLE_LENGTH` with the database check it mirrors.
- [ ] **Step 4: Run to see them pass.** Same command · Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): one title limit, cut between whole characters`

### Task 2: The title field

**Files:**

- Modify: `apps/web/src/editor/TitleField.tsx`
- Test: `apps/web/src/editor/TitleField.test.tsx`

**Interfaces:**

- Consumes: `limitTitle`, `MAX_TITLE_LENGTH` from `@coauthor/shared` (Task 1).
- Produces: `TitleField` no longer exports `MAX_TITLE_LENGTH` (Task 3 stops importing it).

- [ ] **Step 1: Update and write the tests.**
  - `is an input named Title with the placeholder` (renamed from `…and the limit`): `expect(input().hasAttribute('maxlength')).toBe(false)`.
  - `a pasted title longer than 500 characters is stored as 500`: unchanged (ASCII, so still 500).
  - `300 emoji fit`: paste `'😀'.repeat(300)`; value and stored title equal it.
  - `a pasted title over the limit keeps whole characters`: paste `'x'.repeat(497) + '👨‍👩‍👧'`; value is `'x'.repeat(497)`.
  - `a full title of emoji keeps every one` (Review Focus 3): render with `title: '😀'.repeat(500)`, focus, change to `'😀'.repeat(500) + 'a'`; the value is `'😀'.repeat(500)`.
  - `doesn't cut while composing`: `compositionStart`, then change to `'x'.repeat(510)`; the value has 510 letters.
  - `cuts what composition confirmed` (Review Focus 1): continue the above with `compositionEnd`; the value is `'x'.repeat(500)`, and after blur the stored title is too.
  - `never stores more than the limit, even mid-composition` (Review Focus 2): `compositionStart`, change to `'x'.repeat(510)`, then blur; the stored title is `'x'.repeat(500)`.
- [ ] **Step 2: Run to see the new ones fail.** Run: `pnpm --filter @coauthor/web exec vitest run src/editor/TitleField` · Expected: the `maxlength`, emoji, composition and full-title tests fail.
- [ ] **Step 3: Implement.**
  - Remove the local `MAX_TITLE_LENGTH` and the input's `maxLength`.
  - Track composition in a ref, set by `onCompositionStart` and `onCompositionEnd`.
  - `onChange`: show the value cut by `limitTitle`, or uncut while composing. The pending rename always holds `limitTitle(value)`, so nothing over the limit is ever written.
  - `onCompositionEnd`: put the cut value through the same path as `onChange`.
- [ ] **Step 4: Run to see them pass.** Same command · Expected: PASS, including the existing composition-Enter test.
- [ ] **Step 5: Commit** `fix(web): the title field counts the limit as the database does`

### Task 3: Copy titles, docs, full check

**Files:**

- Modify: `apps/web/src/editor/make-copy.ts`, `apps/web/src/editor/make-copy.test.ts`, `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (4.11a row)

**Interfaces:**

- Consumes: `limitTitle` (Task 1).

- [ ] **Step 1: Write the failing test** in `make-copy.test.ts`: `copyTitle drops a joined emoji whole`: `copyTitle('x'.repeat(489) + '👨‍👩‍👧')` is `'Copy of ' + 'x'.repeat(489)` (8 + 489 + 5 = 502). The existing `copyTitle` tests stay.
- [ ] **Step 2: Run to see it fail.** Run: `pnpm --filter @coauthor/web exec vitest run src/editor/make-copy` · Expected: FAIL. Today's code-point cut keeps 3 of the family's 5 code points.
- [ ] **Step 3: Implement.** `copyTitle(title) = limitTitle(\`Copy of ${displayTitle(title)}\`)`, importing from `@coauthor/shared`; drop the `TitleField` import.
- [ ] **Step 4: Run to see it pass.** Same command · Expected: PASS.
- [ ] **Step 5: Docs.** Slice plan 4.11a: `**Done {date}:**` plus anything built differently from the design. Then run `pnpm exec prettier --write` on the file.
- [ ] **Step 6: Full check.** Run: `pnpm typecheck && pnpm lint && pnpm test` · Expected: all pass.
- [ ] **Step 7: Commit** `fix(web): copy titles cut between whole characters; docs: 4.11a outcome`
