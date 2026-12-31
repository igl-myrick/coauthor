# Design system (task 1.9)

Status: approved by the maintainer · 2026-12-07

This is the design system for coauthor's V1 web and desktop UI: the look, the layout shells, the screen and component inventories, the states every screen shows, the preset colors, and the page-color decision. Task 1.9 in the slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`) asks for it. It is a spec, not code: each component is built in the task that first needs it. Terms follow `GLOSSARY.md`; styling rules follow `CLAUDE.md` and `PLY.md`.

**Visual reference:** the mockups live on a canvas, [coauthor — visual directions](https://claude.ai/artifact/TBt4UxB7AZ4MYYwJHVtiXu) (private to the maintainer). The direction chosen is **B · Graphite**, and the two "Editor" frames show it inside a document. Where the canvas and this document disagree, this document wins (see §3.4 for the one known difference).

Decisions marked **(maintainer)** were made by the maintainer in the design conversation on 2026-12-07. Decisions marked **(call)** were made while writing this and can be overruled.

---

## 1. Intent

coauthor should look sleek, dark and modern, with usability first **(maintainer)**.

- **Who it's for:** mostly people who share and organize a lot, without being unfriendly to people who sit and write for hours **(maintainer)**. So lists, navigation, sharing and status get the most design attention, and the editor gets a calm, uncluttered writing surface.
- **What to avoid:** dense, tabbed menus like Word's ribbon **(maintainer)**. Formatting lives in one slim toolbar and short context menus.
- **Shape language:** smooth and rounded everywhere except the document page, which is near-square like paper **(maintainer)**.

### Goals

- One theme layer so every screen built in later tasks looks the same without per-task design work.
- Dark and light themes that both meet WCAG 2.1 AA, with ply's focus, reduced-motion and screen-reader defaults intact.
- A layout that V2's projects slot into without redesign (§8).

### Non-goals

- Building components. Each is built by the task in §6's "Built in" column.
- V2 screens. §8 only describes how they fit.
- A marketing site or landing page.

### Anti-goals

- Color carrying meaning on its own. Every status has words and an icon.
- Glass or gradients behind anything a person reads or edits for long.
- A second CSS framework, CSS-in-JS, or utility classes that ply doesn't define (`CLAUDE.md`).

---

## 2. Approaches

|                             | Approach                                                                                                                                                                                                                                                                                                  | Trade-off                                                                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chosen** **(maintainer)** | **A coauthor theme layered on ply.** Two `data-theme` blocks set ply's `--ply-*` variables, plus a few `--co-*` variables for what ply has no variable for. ply's semantic elements and classes are used where they fit; the rest are small components with their own CSS files that read only variables. | One catch: a custom `data-theme` turns off ply's automatic dark mode, so a small piece of code applies the theme for the user's setting (§3.1).                  |
| Rejected                    | **Rebuild ply from its Sass source with coauthor's values.**                                                                                                                                                                                                                                              | Deeper control, but adds Sass and ties coauthor to ply's internal files, so every ply update means re-checking the changes.                                      |
| Rejected                    | **ply's built-in dark and light, accent changed only.**                                                                                                                                                                                                                                                   | Quickest, but ply's default dark isn't Graphite; the surfaces, borders and rail tint would be patched piece by piece, which is the chosen approach done messily. |

---

## 3. Foundations

### 3.1 Themes

- **Two themes:** `coauthor-dark` and `coauthor-light`, set as `data-theme` on `<html>`.
- **Dark is the default for everyone**, whatever the operating system's setting **(maintainer)**.
- **A Theme setting** offers Dark, Light and Match system **(maintainer)**. Match system follows `prefers-color-scheme` live. The choice is per device, stored with the app's other UI preferences (Zustand, persisted locally) **(call)**.
- **No flash of the wrong theme:** the theme is applied by a small script loaded in `index.html`'s `<head>`, before the app renders **(call)**. It reads only the stored preference. The desktop CSP allows scripts only from the app, so the script is either a separate bundled file or an inline script allowed by its CSP hash; task 1.10 decides which.
- **ply's automatic dark values do not apply under a custom theme** (`PLY.md`, Dark mode). Each theme block must therefore set **every** `--ply-*` variable the app uses, including ply's color surfaces (`--ply-{color}-surface`, `-border`, `-1`…`-3`) for any color a component uses. Task 1.7 checks `PLY.md` against the installed ply; task 1.10 writes the theme blocks against `ply-classes.json`'s `customProperties` list.
- **`CLAUDE.md` update:** its Styling rule "Theme follows `prefers-color-scheme`; manual override uses `data-theme`" becomes "Dark by default; the Theme setting (Dark, Light, Match system) sets `data-theme` to `coauthor-dark` or `coauthor-light`." Approved by the maintainer; made in this task's branch.

### 3.2 Color

Values for the dark theme first, light after. All text pairs are checked to at least 4.5:1 against the surface they sit on; borders and focus rings to at least 3:1 where they carry meaning. An input's fill is close to the surface around it, so its border is what shows where the field is: `--co-border-input` meets 3:1 against the surface, the app background, the muted surface and the input fill. The plain and strong borders only divide areas, so they stay soft.

**Surfaces and text**

| Role                                            | Variable               | Dark      | Light     |
| ----------------------------------------------- | ---------------------- | --------- | --------- |
| App background                                  | `--ply-bg-body`        | `#0b0c0f` | `#f6f7f9` |
| Surface (cards, toolbar, menus, dialogs)        | `--ply-bg-surface`     | `#17191e` | `#ffffff` |
| Muted surface (hover, selected row)             | `--ply-bg-muted`       | `#1d1f25` | `#eef0f3` |
| Border                                          | `--ply-border-color`   | `#1f2127` | `#e3e5e9` |
| Strong border (menu edges)                      | `--co-border-strong`   | `#2c2f37` | `#cfd2d8` |
| Input border (text fields, selects, checkboxes) | `--co-border-input`    | `#6a6e79` | `#7c818b` |
| Body text                                       | `--ply-color-body`     | `#eceef2` | `#16181d` |
| Headings                                        | `--ply-color-headings` | `#f2f3f6` | `#0f1014` |
| Secondary text (`text-secondary`)               | —                      | `#a1a4ad` | `#4f535c` |
| Tertiary text (`text-tertiary`)                 | —                      | `#81858f` | `#6b6f78` |

The secondary and tertiary rows map to whatever variables ply's `text-secondary` and `text-tertiary` classes read; task 1.10 finds their names in `ply-classes.json`.

**Accent (teal)** **(maintainer: B's teal)**

| Role                         | Variable                                     | Dark      | Light     |
| ---------------------------- | -------------------------------------------- | --------- | --------- |
| Primary button, active marks | `--ply-btn-default-bg`, `--ply-color-accent` | `#3ec7b5` | `#0b7a6d` |
| Text on accent               | `--co-on-accent`                             | `#06201c` | `#ffffff` |
| Links and accent text        | link color                                   | `#5fd8c6` | `#0b7a6d` |

Hover and active button shades come from ply's `color-mix()`; the explicit `-hover`/`-active` fallbacks are set too (`PLY.md`, browser compatibility).

**Rail (the soft color the maintainer asked for)**

| Role                | Variable             | Dark      | Light     |
| ------------------- | -------------------- | --------- | --------- |
| Rail background     | `--co-rail-bg`       | `#0f1716` | `#eef5f4` |
| Rail border         | `--co-rail-border`   | `#1c2826` | `#d6e6e3` |
| Rail item, selected | `--co-rail-selected` | `#1a2624` | `#dcefeb` |
| Rail text           | —                    | `#a9b3b1` | `#46514f` |

The selected item also gets a 2 px accent bar on its leading edge, so selection doesn't rely on the background tint alone.

**Status**

| Status                                  | Variable       | Dark      | Light     |
| --------------------------------------- | -------------- | --------- | --------- |
| Success (Saved)                         | `--co-success` | `#5ee0a0` | `#1d7a46` |
| Warning (offline, waiting)              | `--co-warning` | `#ffcf7a` | `#8a5a00` |
| Danger (not saved, destructive actions) | `--co-danger`  | `#ff9b9b` | `#b42318` |

**Comment highlights** (4.10c, maintainer 2026-12-17): teal, which no text highlight color uses, with an underline so they don't rely on color alone. Page text is at least 4.5:1 on both backgrounds; the underline is at least 3:1 on them and on the page.

| Role                       | Variable                          | Dark      | Light     |
| -------------------------- | --------------------------------- | --------- | --------- |
| Highlight                  | `--co-comment-highlight`          | `#163a36` | `#d9f2ee` |
| Highlight, selected thread | `--co-comment-highlight-selected` | `#22564f` | `#b3e5dd` |
| Underline                  | `--co-comment-underline`          | `#3ec7b5` | `#0b7a6d` |

A status color appears only next to words that say the same thing (§5).

### 3.3 The document page

- **The page follows the theme** **(maintainer)**: a dark page in the dark theme, a white page in the light theme. It is not always paper-white.
- **Page colors:** dark `#16181c` with text `#e2e4e9` and a `#24272e` border; light `#ffffff` with text `#1d1e22` and no border.
- **Custom colors:** a custom text or highlight color is stored and rendered as chosen (slice plan §3.1), so it can read poorly in the other theme. The color picker shows the chosen color on both page colors before it is applied, and that is the only safeguard: content is never changed to fix contrast **(call)**.
- **Shape:** 4 px corners (`--ply-radius-sm`); a soft shadow in dark, a hairline shadow in light.
- **Width:** 680 px of page on wide screens, with 56–64 px inner padding; the page fills the width below 760 px.

### 3.4 Glass and gradient

Per the maintainer: pages get a glassy look with a soft gradient, but everything a person reads or edits sits on a solid surface **(maintainer)**.

- **Gradient backdrop:** only on the document route (and V2's notes route). Two large, blurred glows on the app background: teal at about 10 % opacity, top center, and violet `#8b7cff` at about 9 %, bottom right. In light: the same hues at about 6 %. The home list, dialogs and settings have no gradient **(call)**.
- **Glass:** only the document header (`rgba` surface at about 55 % with a 20 px backdrop blur).
- **Solid:** the page, the toolbar, comment cards, menus, popovers and dialogs **(maintainer)**. The canvas's direction B shows a glass menu; that is superseded.
- **Fallbacks:** where `backdrop-filter` is unsupported, or `prefers-reduced-transparency: reduce` matches, glass becomes the solid surface color. `prefers-contrast: more` removes the gradient and glass.

### 3.5 Typography

- **Font:** Inter, bundled with the app (not loaded from Google) so it works offline **(maintainer)**. A variable-weight Inter package is the expected choice (`@fontsource-variable/inter` or self-hosted `woff2` files in `apps/web`); task 1.10 picks one.
- Set through `--ply-font-body` and `--ply-font-heading`. Code uses ply's default `--ply-font-mono` (no new font) **(call)**.
- **Weights:** 400 body, 500 labels and row titles, 600 headings and primary buttons.
- **UI sizes:** 12 px (column labels, badges), 13 px (meta, status), 14 px (rows, buttons, menus), 15 px (document title in the header), 26 px (list headings).
- **Document content:** 16 px body at 1.7 line height; H1 28 px, H2 22 px, H3 19 px, all 600. Inline code and code blocks in the mono font at 14 px.

### 3.6 Shape, spacing, sizing

- **Corners:** buttons, inputs, list rows on hover, menus, dialogs: `--ply-radius-lg` (12 px) for large controls and surfaces, `--ply-radius-md` (8 px) for toolbar buttons and badges. The page: 4 px. Avatars and status dots: round. Primary buttons are rounded rectangles, not pills **(maintainer: B's shapes)**.
- **Spacing and control sizes:** ply's scales as they are (`--ply-space-*`, `--ply-control-*`).
- **Touch targets:** at least 44 × 44 px for every clickable thing, including icon-only buttons whose visible shape is smaller.

### 3.7 Icons

- **Lucide** **(maintainer)**, through `lucide-react`.
- Stroke width 1.75–2, 16–20 px. Icons inherit text color.
- An icon-only button has an `aria-label` and a tooltip with the same words. Decorative icons are `aria-hidden`.
- Fixed icons: Documents (file-text), Recent (clock), Starred (star), Shared with you (users), Archived (archive), Trash (trash-2), New document (plus), Notes in V2 (pencil-line), Settings (settings), Back to projects in V2 (chevron-left), Collapse/expand rail (panel-left-close / panel-left-open) **(call)**.

### 3.8 Preset colors

The eight names are fixed by slice plan §3.1. Each preset has a light-theme and a dark-theme value, for text color and for highlight. Text values are at least 4.5:1 on their page; highlight values keep the page's body text at least 4.5:1.

| Preset   | Text, light page | Text, dark page | Highlight, light page | Highlight, dark page |
| -------- | ---------------- | --------------- | --------------------- | -------------------- |
| `red`    | `#c62828`        | `#ff8a80`       | `#ffd6d1`             | `#6b2a27`            |
| `orange` | `#b45309`        | `#ffab5e`       | `#ffe0bf`             | `#6b4119`            |
| `yellow` | `#8d6a00`        | `#f2d45c`       | `#fff1a8`             | `#5e5016`            |
| `green`  | `#2e7d32`        | `#7fd68a`       | `#d3f2d0`             | `#24502b`            |
| `blue`   | `#1d5fc7`        | `#7fb2ff`       | `#d4e5ff`             | `#1f3f6b`            |
| `purple` | `#7b3fc4`        | `#c4a3ff`       | `#e8dcff`             | `#43306b`            |
| `pink`   | `#c2185b`        | `#ff8fc0`       | `#ffd9ea`             | `#64284a`            |
| `gray`   | `#5f6368`        | `#a8adb5`       | `#e6e7ea`             | `#3a3d44`            |

- Variables: `--co-text-{name}` and `--co-highlight-{name}`, set in each theme block. The editor renders `preset:{name}` through them.
- **Export** (slice plan §3.1 maps presets to hex) uses the **light** values, since exported HTML and printed PDFs are read on white **(call)**.
- Values are verified with a contrast checker when task 4.2 builds the pickers; a value that fails is adjusted there without a new decision.

### 3.9 Motion

- Rail collapse and expand: 160 ms width transition. Menus and dialogs: 120 ms fade. A single thread's card: 150 ms fade and rise (threads design, 2026-12-17). The syncing icon spins and the read-only caret blinks. Nothing else animates.
- ply's `prefers-reduced-motion` handling stays on; custom transitions use the same media query.

---

## 4. Layout shells

### 4.1 Signed-out shell

A centered solid card on the plain app background: the coauthor name, "Continue with Google" and "Continue with GitHub" buttons, and (local development builds only, task 1.8) the email form below a divider. The desktop variant adds a waiting state, "Finish signing in in your browser", with a Cancel button (6.3).

### 4.2 The rail

The left navigation, one component with two levels **(maintainer)**.

- **Expanded:** 248 px. **Collapsed:** 68 px, icons only, which still navigate without expanding **(maintainer)**. A Collapse/Expand button sits at the bottom. The state is remembered per device **(call)**.
- **Home level (V1's only level):** the coauthor name; a New document primary button (icon-only when collapsed); then All documents, Recent, Starred, Shared with you, Archived, Trash; then, at the bottom, the sync status line (§5) and the account button.
- **Space level (V2, not built in V1):** a back arrow to Projects and the project's name at the top, then Documents, Notes and Settings **(maintainer)**. See §8.
- Each list item appears when the task that builds its list lands (§7); the rail never shows a link to a list that doesn't exist yet.
- **Account button:** opens the account menu: the user's name and email, Theme (Dark / Light / Match system), Account settings (7.2), Sign out.
- **Accessibility:** a `<nav aria-label="Main">` with links; the current one has `aria-current="page"`. Collapsed, each link keeps its accessible name and shows a tooltip.
- **Phones and narrow windows:** §4.5.

### 4.3 Home shell

The rail plus a main area: a heading with the list's name, a search field, and the list (§6, Item row). Plain app background, no gradient. Matches the canvas's "B · Graphite" frame, minus the glass menu.

### 4.4 Document shell

Matches the canvas's two "Editor" frames.

- **Rail:** the home level in V1. When a document opens, the rail keeps whatever state the user last chose **(call)**.
- **Header (glass):** the document title (editable for editors and owners, writes `document.update`), the status line (§5), presence avatars, a Share button (owner only in 2.4; everyone in 4.4 for Leave and viewing collaborators), and a "⋯" document menu holding Make a copy (4.11; the row menu doesn't have it, maintainer 2026-12-18), then Export as HTML and Print or save as PDF (4.12).
- **Toolbar (solid, centered above the page):** paragraph style, bold, italic, underline, text color, highlight, lists, link, comment. Less-used formats (strikethrough, inline code, code block, blockquote, checklist, horizontal rule) sit in a "More" menu at the end, so the bar stays one row **(call)**. Hidden for viewers; commenters see only Comment.
- **Page:** §3.3. **Comments:** cards in a right margin beside their highlight (4.10c); where the margin doesn't fit, and on smaller screens, §4.5. A **Comments** button in the header opens the panel or sheet at every size (maintainer, 2026-12-16).
- **Banners** (read-only, trashed, outdated app) sit between the header and the toolbar, full width of the page (§5).

### 4.5 Phones and narrow windows

Phones are a supported V1 target, not just narrow windows **(maintainer)**. The installed web app must work at 375 px wide. Canvas frames "Phone · home" and "Phone · document" show it.

**Breakpoints** **(call)**: phone below 768 px (ply's `phone-*` range), tablet 768–1099 px, desktop 1100 px and up.

| Part                       | Desktop                                                                   | Tablet                              | Phone                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rail                       | Expanded or collapsed, user's choice                                      | Collapsed by default                | Hidden; a drawer opened from a menu button in the header, closed by choosing a link, Escape, or tapping outside                                                                           |
| New document               | Rail button                                                               | Rail button                         | "+" icon button in the list header                                                                                                                                                        |
| Search                     | Field in the list header                                                  | Field                               | Search icon that opens the field across the header                                                                                                                                        |
| Item row                   | One line, all columns                                                     | Collaborators column hidden         | Two lines: title, then "Owner · last edited"; badge under them; avatars hidden; "⋯" stays                                                                                                 |
| Document header            | Title, status, avatars, Share, "⋯"                                        | Same                                | Menu button, title (truncated), status as an icon whose label stays readable by screen readers and appears on tap, Share as an icon button, "⋯". Presence becomes one avatar with a count |
| Toolbar                    | Centered above the page                                                   | Same                                | Pinned to the bottom of the screen, above the on-screen keyboard, shown while editing; one row that scrolls sideways; "More" stays at the end                                             |
| Page                       | 680 px                                                                    | Fills the width minus 32 px margins | Fills the width; 20 px padding; no border or shadow                                                                                                                                       |
| Comments                   | Right margin when the page area has room for it, otherwise the side panel | Side panel from the header          | Bottom sheet, opened from a highlight or from the header                                                                                                                                  |
| Menus                      | Popover                                                                   | Popover                             | Bottom sheet                                                                                                                                                                              |
| Dialogs (share and others) | Centered `<dialog>`                                                       | Centered                            | Full-screen `<dialog>` with a close button in its header                                                                                                                                  |

- Touch targets stay at least 44 × 44 px everywhere (§3.6); on phones, rows are at least 56 px tall.
- The bottom toolbar follows the on-screen keyboard through the `visualViewport` API; the builder of 4.2 handles the details.
- The phone layout of each part is built in the same task as the part (§6), not in a later task.
- **Tests:** each UI task whose component has a phone layout tests it at a phone width (Vitest + React Testing Library for layout switches, and Playwright's mobile viewport where the task has a Playwright flow).

---

## 5. States

Every screen shows its state in the same places: a **status line** (in the document header, and at the bottom of the rail for the app as a whole), **row badges** in lists, and **banners** for anything that changes what the user can do. Words and an icon, never color alone.

| State                    | Where and how                                                                                                                                                                                         | Words (examples)                                                                                                                                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Loading                  | Lists: skeleton rows after 300 ms (nothing before, so fast loads don't flicker). Editor: the page with skeleton lines. No spinners on content.                                                        | —                                                                                                                                                                                                                                    |
| Empty                    | The list area: a short heading, one line, and an action where one exists.                                                                                                                             | All documents: "Start your first document" · Starred: "Star a document to find it here" · Shared with you: "Documents others share with you appear here" · Archived: "Documents you archive appear here" · Trash: "Nothing in Trash" |
| Saved / synced           | Status line, success icon.                                                                                                                                                                            | "Saved" (document) · "All changes synced", or "Your changes are synced" when this tab doesn't know how syncing is going (rail)                                                                                                       |
| Syncing                  | Status line, spinning icon (static under reduced motion).                                                                                                                                             | "Syncing…"                                                                                                                                                                                                                           |
| Offline                  | Status line, warning icon; rail status line too.                                                                                                                                                      | "Offline · changes saved on this device" · "Offline · 2 documents waiting" (rail)                                                                                                                                                    |
| Not syncing (5.2)        | Status line, warning icon; the rail when the server refused the session or this browser can't sync.                                                                                                   | "Not syncing" · "Not syncing · 2 documents waiting" (rail)                                                                                                                                                                           |
| Server unreachable (5.2) | Status line, warning icon; the rail after two failed syncs in a row.                                                                                                                                  | "Can't reach the server" · "Can't reach the server · 2 documents waiting" (rail)                                                                                                                                                     |
| Waiting documents (5.2)  | Rail status line, and a row badge in warning color with a cloud icon, which isn't a button. "Not saved" takes the badge's place when both apply.                                                      | "1 document waiting" · "2 documents waiting" (rail) · "Waiting" (badge, read out as "Waiting to sync")                                                                                                                               |
| Rejected change (4.9)    | Row badge in danger color with an icon, and a banner in the open document; opening either shows the change, the reason and actions. Also for edits the server refused after a role was lowered (5.3). | "Not saved" · the change and its reason · Dismiss; Retry, Discard for a rejected create; Discard, Save as a new document for set-aside edits                                                                                         |
| Read-only                | Banner.                                                                                                                                                                                               | "You can view this document" · "You can view and comment on this document"                                                                                                                                                           |
| Outdated app (ADR 0004)  | Banner with an action; the editor is non-editable.                                                                                                                                                    | "Update coauthor to keep editing" · Update                                                                                                                                                                                           |
| Trashed                  | Banner for the owner (read-only view, 4.8); full-page state for others.                                                                                                                               | "This document is in Trash" · Restore · "Moved to trash by {name}"                                                                                                                                                                   |
| Access lost              | Full-page state in place of the editor, with a way out (5.3a).                                                                                                                                        | "You no longer have access to this document" · "Your access to "{title}" has ended, or the document was deleted forever." · Back to documents                                                                                        |
| Unknown user             | Avatar with a neutral icon.                                                                                                                                                                           | "Unknown user"                                                                                                                                                                                                                       |

The rail counts **documents**, not changes (maintainer, 2026-12-29). Which words show when is in the [sync status design](2026-12-29-sync-status-design.md), §3.

Status line text uses glossary words: "Last edited", not "modified"; "Trash", never "delete" for documents.

---

## 6. Components

Each is built in the first task that needs it, as its own file with its own CSS file, using only ply classes and theme variables.

| Component                                              | Basis in ply                                                          | Built in                       |
| ------------------------------------------------------ | --------------------------------------------------------------------- | ------------------------------ |
| Theme blocks, the theme script, Inter and Lucide       | `data-theme` (§3.1)                                                   | 1.10                           |
| Rail (both levels' structure; V1 fills the home level) | `<nav>`, custom CSS                                                   | 2.1                            |
| Account menu                                           | custom menu (below)                                                   | 2.1                            |
| Menu (row "⋯", document "⋯", account)                  | `<button>` + a popover with `role="menu"`, roving tabindex (`PLY.md`) | 2.1                            |
| Status line                                            | custom, `role="status"`                                               | 2.1 (rail), 2.3 (header)       |
| Item row (one row of a list)                           | `<table>` or list markup, custom CSS                                  | 2.2                            |
| List heading with search                               | `.form`, `<form role="search">`                                       | 2.2                            |
| Empty and loading states                               | custom                                                                | 2.2                            |
| Document header                                        | custom, glass                                                         | 2.3                            |
| Banner                                                 | ply `alert`, colored with `--co-*`                                    | 2.3                            |
| Page                                                   | `<article>`, custom CSS                                               | 2.3                            |
| Dialog                                                 | `<dialog>`                                                            | 2.4                            |
| Share dialog                                           | `<dialog>`, `.form`                                                   | 2.4, extended in 4.4–4.6, 4.11 |
| Avatar and avatar stack                                | custom                                                                | 2.4                            |
| Toolbar and color pickers                              | `.btn-group joined`, `btn-ghost btn-icon`                             | 4.2                            |
| Presence cursors                                       | Tiptap's cursor extension, styled with avatar colors                  | 4.1                            |
| Comment card and thread                                | custom, solid surface                                                 | 4.10c                          |
| Toast (update available, transient confirmations)      | custom, `aria-live="polite"`                                          | 5.5                            |
| Full-page state (access lost, trashed for others)      | custom                                                                | 4.8, 5.3a                      |

**Item row:** title with icon, owner, collaborators (avatar stack), last edited, badge slot, and a "⋯" menu. The row takes the item to show rather than a document in particular, so V2's project rows reuse it (§8) **(maintainer)**. Row menu for documents: Open, Share, Star, Archive, Move to trash (owner only); Make a copy is only in the document's "⋯" menu (maintainer, 2026-12-18); in Trash: Restore, Delete forever.

**Presence colors:** each collaborator gets one of eight colors picked from their user id, with label text at 4.5:1; the exact list is left to 4.1.

---

## 7. Screen inventory

| Milestone | Screen or part                                                                                 | Task    |
| --------- | ---------------------------------------------------------------------------------------------- | ------- |
| 1         | Theme layer (no screen of its own)                                                             | 1.10    |
| 1         | Sign-in (§4.1)                                                                                 | 1.8     |
| 2         | App shell: rail with All documents, account menu with Theme and Sign out                       | 2.1     |
| 2         | All documents list, New document                                                               | 2.2     |
| 2         | Document: header, page, read-only and outdated-app banners                                     | 2.3     |
| 2         | Share dialog: search, add with a role, collaborator list                                       | 2.4     |
| 4         | Presence avatars in the header; cursors on the page                                            | 4.1     |
| 4         | Toolbar with both color pickers                                                                | 4.2     |
| 4         | Share dialog: change role, revoke, transfer, leave                                             | 4.4     |
| 4         | Share dialog: invites                                                                          | 4.5     |
| 4         | Share dialog: share links; the link-redeem page                                                | 4.6     |
| 4         | Recent, Starred, Shared with you, Archived lists; star and archive actions                     | 4.7     |
| 4         | Trash list; read-only trashed view; "Moved to trash by {name}"                                 | 4.8     |
| 4         | Rejected changes: row badges, reason and actions                                               | 4.9     |
| 4         | Comments margin and threads                                                                    | 4.10c   |
| 4         | Make a copy in the document's "⋯" menu; the owner's allow-copies checkbox in the share dialog  | 4.11    |
| 4         | Import beside New document (rail, phone drawer, empty state); Export and Print in the "⋯" menu | 4.12    |
| 5         | Sync status in the rail and header                                                             | 5.2     |
| 5         | "Not saved" dialog: set-aside edits (`2026-12-24-refused-edits-design.md`)                     | 5.3     |
| 5         | Lost-access state                                                                              | 5.3a    |
| 5         | Sign-out with unsynced changes dialog (`2026-12-24-sign-out-unsynced-design.md`)               | 5.4     |
| 5         | Update-available toast                                                                         | 5.5     |
| 6         | Desktop: the same screens; sign-in waiting state                                               | 6.1–6.3 |
| 7         | Account settings page; account deletion flow                                                   | 7.2     |

**Changes to the slice plan,** made in this task's branch:

- **New task 1.10, Theme layer** (after 1.7 and 1.9; 1.8 now runs after it): the theme blocks, the theme script, Inter and Lucide. Without it, sign-in (1.8) would be built unstyled and restyled later by another task **(call)**.
- **"Shared with you"** joins task 4.7. The list was the maintainer's; adding it to 4.7 is a call **(call)**. It shows every live document on which the user holds a live access grant with a role other than owner, and which the user has not archived. These documents also appear in All documents: "Shared with you" is a filter, not a separate place. If the query needs a new local index, 4.7 adds it in a new `db.version(n)` block, which is a schema change to notify about (`CLAUDE.md`).
- **The Theme setting** in the account menu joins task 2.1, since dark is the default from the first screen **(call; the setting itself is the maintainer's)**.
- The **desktop window** uses the operating system's own title bar, not a custom one, so the Electron rules stay simple **(call)**.

**Changes to `CLAUDE.md`,** made in this task's branch with the maintainer's approval: the Styling rule on themes (§3.1), and Lucide and Inter added to the Tech stack table (§9).

---

## 8. V2 readiness

How V2 fits, so that V1 builds nothing that blocks it. None of this is built in V1.

- **A project is the space** **(maintainer)**. A project holds its documents (usually one, such as an essay, but possibly several), its notes, and its settings. Every document lives in a project in V2, even one person's **(maintainer)**.
- **Sharing a project shares the space**, with everything in it **(maintainer)**. V1's share dialog is built around "the thing being shared", so V2 points the same dialog at a project.
- **Home in V2:** Recent and the other lists show projects instead of documents **(maintainer)**, through the same Item row. A project with one document opens straight into that document **(call)**.
- **Space level of the rail:** back arrow to Projects, the project's name, Documents, Notes, Settings. Settings are per project (members, roles, name); user settings stay in the account menu **(maintainer)**.
- **Notes** get a solid surface like the page, on the gradient backdrop **(maintainer)**.
- **Words:** "space" stays a design word; the UI says "project". "Notes" as an area and "note" as an item need glossary entries when V2 starts, since the glossary avoids "note" for documents today.
- **Migrating V1 documents into projects,** and whether per-document access grants survive V2, are domain-model questions for V2's own spec, not this one.

---

## 9. Dependencies

Approved by the maintainer on 2026-12-07, installed in task 1.10, and added to `CLAUDE.md`'s Tech stack table in this task's branch:

- **Lucide** for icons (`lucide-react` expected).
- **Inter**, bundled with the app (a variable-font package or self-hosted files).

`ply-css` is already on the slice plan's list for 1.7. Nothing else is added.

---

## 10. Left to the builder

- Exact ply variable names behind `text-secondary`, `text-tertiary` and the link color, from `ply-classes.json`.
- Whether the theme script is inline (with a CSP hash) or bundled.
- Exact skeleton, empty-state and banner layouts, within §5's words and places.
- Presence color list (4.1) and small adjustments to preset values that fail a contrast check (4.2).
- The "More" menu's exact contents in the toolbar, as long as the bar stays one row.
- Component file names and props.
