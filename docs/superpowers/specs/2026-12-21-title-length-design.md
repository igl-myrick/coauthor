# Title length (task 4.11a): design

Status: approved by the maintainer · 2026-12-21

A small fix from the 4.11 review (slice plan, 4.11a). "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. Terms follow `GLOSSARY.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

A document's title may be 500 characters, and the database counts characters as code points (`documents.title`: `check (char_length(title) <= 500)`). The title field counts UTF-16 units instead, in `maxLength` and in `next.slice(0, MAX_TITLE_LENGTH)` (`apps/web/src/editor/TitleField.tsx`). An emoji counts twice, so a title full of emoji stops at about 250. A cut at the limit can split an emoji and leave a broken character. 4.11's `copyTitle` counts code points, so the two disagree. This gives the app one rule for "500 characters", and cuts only between whole characters.

Nothing is rejected today: the field only ever allows less than the database does.

## Goals

- One limit and one cut, shared by the title field and copy titles.
- A cut at the limit never splits what a person sees as one character: an emoji, including joined ones (👨‍👩‍👧, flags, skin tones), or a letter with its accents.
- Up to 500 code points can be typed or pasted, as the database allows.
- Typing in Japanese, Chinese or Korean near the limit isn't garbled.

## Non-goals

- Comment bodies (`MAX_BODY`). They are counted in UTF-16 units everywhere and have no database limit behind them, so they're consistent.
- Checking or cutting titles in `packages/sync` (approach B, rejected).
- Telling the user they've reached the limit. The field stops taking more, as it does today.
- 4.12's import. It will call the same function.

## Anti-goals

- A title the server would refuse.
- A broken character at the end of a title.
- Losing a title's end without the person doing anything, such as on their first keystroke in a copy's title.

## Constraints

- No dependency (`Intl.Segmenter` is built into every supported browser and Electron; TypeScript's `ES2023` lib has its types). No migration, no Dexie version, no content schema change.
- ply only, for anything visible (nothing visible changes here).

## Approaches

### Where the cut is made (maintainer, 2026-12-21: on whole characters)

|            | Approach                                                                                                 | Trade-off                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Chosen** | **Whole characters as people see them** (`Intl.Segmenter`, grapheme granularity), up to 500 code points. | Never leaves half an emoji or a stray accent. Built in; slightly more code.                                      |
| Rejected   | **Code points.**                                                                                         | Matches the database directly, but can leave half a joined emoji (👨‍👩 of 👨‍👩‍👧) or split a flag into two letters. |

### Where the rule lives (maintainer, 2026-12-21: A)

|               | Approach                                                                 | Trade-off                                                                                                                              |
| ------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Chosen** | **`packages/shared`**: the limit and the cut, used by web.               | Mirrors a database rule where client and server definitions live; ready for 4.12's import.                                             |
| B. Rejected   | **Also cut in `packages/sync`'s `renameDocument` and `createDocument`.** | Catches any caller, but the save functions would quietly change what they're given, which nothing else there does. No caller needs it. |
| C. Rejected   | **A module in `apps/web` only.**                                         | Simplest, but puts a database rule in the app, and 4.12 may not live there.                                                            |

## Design

**`packages/shared/src/title.ts`** (new), exported from `index.ts`:

- `MAX_TITLE_LENGTH = 500`, with a comment naming the database check it mirrors.
- `limitTitle(title: string): string`: `title` unchanged when it has at most 500 code points. Otherwise its longest start that ends between two graphemes (`Intl.Segmenter` with `granularity: 'grapheme'`) and has at most 500 code points.

**`apps/web/src/editor/TitleField.tsx`:**

- Drops its own `MAX_TITLE_LENGTH` and the input's `maxLength` (browsers enforce `maxLength` in UTF-16 units).
- `onChange` cuts with `limitTitle`, so typing and pasting both stop at the real limit.
- While an input method is composing (`compositionstart` to `compositionend`), it doesn't cut. On `compositionend` it cuts what was confirmed **(call)**: cutting mid-composition can replace the candidate the person is choosing.

**`apps/web/src/editor/make-copy.ts`:** `copyTitle` is `limitTitle(\`Copy of ${displayTitle(title)}\`)`, importing from `@coauthor/shared`, not from `TitleField.tsx`.

## Tests

| What                                                                                                                                                                                                                                                                                                                 | Layer                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `limitTitle`: a title within the limit is unchanged, also when its UTF-16 length is over 500 (300 emoji); 501 letters → 500; a single emoji, a joined family emoji (👨‍👩‍👧), a flag, and a letter with a combining accent that would straddle the limit are each dropped whole; the result never exceeds 500 code points | Vitest (`packages/shared`)     |
| `TitleField`: 300 emoji can be typed or pasted in full; a paste over the limit keeps whole characters; no `maxLength`; composing text isn't cut until composition ends, then is                                                                                                                                      | Vitest + React Testing Library |
| `copyTitle`: the 4.11 cases still pass; a joined emoji at the boundary is dropped whole                                                                                                                                                                                                                              | Vitest                         |

## Left to the builder

- Whether `limitTitle` takes a fast path for titles of 500 UTF-16 units or fewer (always within the limit).
- How the field tracks composition (a ref set by `onCompositionStart` / `onCompositionEnd`).
