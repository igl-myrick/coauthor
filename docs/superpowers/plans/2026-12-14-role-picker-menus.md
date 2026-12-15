# Role picker menus Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the share dialog's two native role `<select>`s with the app's `Menu`, choosing the role when adding.

**Architecture:** `Menu` gains an optional `buttonDisabled`. `AddPeople` drops its role state and select; each result's Add is a `Menu` whose items call `add(person, role)`. `CollaboratorControls` swaps the select for a `Menu` of radio items. `CollaboratorList` finds role buttons by a class instead of `select` for focus after revoking.

**Tech Stack:** React, ply, Lucide, Vitest + RTL, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-14-role-picker-menus-design.md`

## Global Constraints

- ply only; no dependency changes. Copy: `Add as editor`, `Add as commenter`, `Add as viewer`; `Role for {name}`; menu name `Add {name} as`.
- Never write a grant before the role is chosen.

## Review Focus

- Choosing the row's current role writes nothing (no extra outbox entry): test in Task 3.
- Add's menu button disabled while stale or adding: existing stale test, now on the menu button.
- Focus after revoke lands on the next row's role button: existing test, updated query.
- Escape in the Add menu returns focus to that Add button: test in Task 2.
- Phone: role button gets 44px min height (CSS; checked by hand / e2e screenshot not required).

---

### Task 1: `Menu` `buttonDisabled`

**Files:** Modify `apps/web/src/shell/Menu.tsx`, `apps/web/src/shell/Menu.test.tsx`

- [ ] Test `a disabled button doesn't open`: render with `buttonDisabled`; button has `disabled`; clicking shows no `menu`.
- [ ] Add `buttonDisabled?: boolean` and pass to the button's `disabled`. Also close the menu if it becomes disabled while open.

### Task 2: Add with a role menu

**Files:** Modify `apps/web/src/sharing/AddPeople.tsx`, `AddPeople.test.tsx`, `ShareDialog.css`

- [ ] Update tests: `addAs(name, role)` helper clicks `button "Add {name}"` then `menuitem "Add as {role}"`. `adds a person with the chosen role` uses commenter; menu items in order are the three `Add as …`; offline test drops the role assertion; Escape returns focus to the Add button.
- [ ] Implement: remove `role` state and the select; `add(person, role)`; the Add button is a `Menu` (`label="Add {name} as"`, `buttonLabel="Add {name}"`, `button` = `Add` + `ChevronDown size 16`, `buttonClassName="btn btn-sm"`, `buttonDisabled={adding !== null || search.stale}`).

### Task 3: Row role menu

**Files:** Modify `CollaboratorControls.tsx`, `CollaboratorList.tsx`, `ManageCollaborators.test.tsx`, `ShareDialog.css`, e2e queries if any

- [ ] Update tests: `roleButton(name)` = `button "Role for {name}"`; `chooseRole(name, label)` clicks it then `menuitemradio label`. Assert the button's text is the role label and the current radio has `aria-checked="true"`. New test: choosing the current role adds no outbox entry. `combobox` absence checks become `button /^Role for/` absence.
- [ ] Implement: `Menu` with `label="Role for {name}"`, `button` = role label + `ChevronDown`, `buttonClassName="btn btn-ghost btn-sm share-dialog-role"`, radio entries; `onSelect` skips the current role. `CollaboratorList` queries `.share-dialog-role`. CSS: phone `.share-dialog-person-controls .menu:first-child` flexes, `.share-dialog-role` min-height 44px.
- [ ] Run `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`, then `pnpm test:e2e`; commit.
