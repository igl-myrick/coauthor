# Role picker menus (share dialog)

A small change after 4.4 (managing collaborators). Approved by the maintainer on 2026-12-14.

## Why

Hand-testing 4.4, the maintainer found the share dialog's two native `<select>` role pickers out of place against ply's styling, and the Role select beside the Add people field made the dialog cramped. They proposed choosing the role at the moment of adding.

## Goals

- Add people: no separate Role select. Each search result's **Add** button opens the app's `Menu` with `Add as editor`, `Add as commenter`, `Add as viewer`; choosing one shares at that role at once.
- A collaborator row's role select becomes a `Menu` button showing the current role (`Editor ⌄`), listing `Editor`, `Commenter`, `Viewer` as radio items with the current one checked.

## Non-goals and anti-goals

- No separate Confirm step after choosing a role.
- Never add at a default role and change it after: that briefly grants more than intended (editing).
- No change to roles, announcements, failure messages, or what is written to the outbox.

## Approaches

1. **The app's `Menu` for both (chosen).** It already matches the row's "⋯" menu, has radio items with a ✓, keyboard handling, Escape back to the button, and a 44px-item bottom sheet on phones.
2. Keep native selects and restyle them: ply can't make the open list match, and the cramped layout stays.
3. Add, then a role step with Confirm: an extra click for every add, which the maintainer didn't want.

## Design

- **Search result.** Button `Add` with a Lucide `ChevronDown`, `btn btn-sm`, accessible name `Add {name}`. The menu is named `Add {name} as`; items `Add as editor`, `Add as commenter`, `Add as viewer` (from `SHARED_ROLE_OPTIONS`). Choosing one calls `shareDocument` at that role and announces `Added {name} as {role}`, as before. The button is disabled while an add is in flight and while results are stale, so `Menu` gets an optional `buttonDisabled` prop **(call)**.
- **Collaborator row.** Button showing the role label and a `ChevronDown`, `btn btn-ghost btn-sm` like the "⋯" beside it, accessible name `Role for {name}`. Radio items `Editor`, `Commenter`, `Viewer`, the current one checked. Choosing the current role writes nothing **(call)**. A failed write keeps the stored role and announces `Couldn't change {name}'s role. Try again.`
- **Focus.** Escape returns focus to the menu's button (the `Menu` already does). After a revoke, focus moves to the next row's role button, as it did to its select.
- **Phones.** Both menus open as the existing bottom sheet; the row's role button is at least 44px tall and fills the second line, as the select did.
