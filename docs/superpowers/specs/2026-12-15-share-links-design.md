# Share links (task 4.6): design

Status: approved by the maintainer · 2026-12-15 · builder check answered 2026-12-15

This is task 4.6 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`). It extends the share dialog from 2.4, 4.4 and 4.5 (`2026-12-09-share-dialog-design.md`, `2026-12-14-managing-collaborators-design.md`, `2026-12-15-invites-design.md`, all in `docs/superpowers/specs/`) and adds the page that a share link opens. "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. Terms follow `GLOSSARY.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

Adding people and inviting them both need an email address. A share link covers everyone else: the owner creates a link with a fixed role, sends it however they like, and any signed-in user who opens it gets that role.

### The whole path

1. The owner presses `Create link`, picks a role and an expiry, and copies the link.
2. Ben opens it. He isn't signed in, so he signs in first.
3. A page shows which account he is signed in with. He presses `Open document`.
4. He gets the link's role and the document opens. The owner sees him under People with access, and the link's row says 1 person joined.

## Goals

- Create a link with a role and an expiry of 1 day, 7 days, 30 days or none, starting at 30 days (maintainer, 2026-12-15).
- List a document's links, and revoke one.
- A page that redeems a link, after a confirmation that names the account, and that survives signing in.
- Shared types for the share link RPC payloads, checked against the database (slice plan, 4.6).
- Phone layouts for all of it (design system §4.5).

## Non-goals

- Access without signing in (the spec's non-goals).
- Showing or copying a link again after it was created. Only its hash is stored.
- Changing a link's role or expiry. The owner revokes it and creates another.
- Naming the document or the role before the link is redeemed. The server reveals neither.
- Naming a link, or showing who created it (only the owner can).
- Showing links to non-owners (the RPC is owner only).
- Opening share links in the desktop app. They open in the browser.

## Anti-goals

- Keeping a link's token anywhere but the open dialog's state and the visitor's tab: not in Dexie, the TanStack Query cache, the Zustand store, `localStorage` or a log message.
- Letting the owner believe that revoking a person's access keeps them out while a link still lets them back in.
- Giving an account access before the person has confirmed it.

## Constraints

- No new dependency, no migration, no content schema change. `create_share_link`, `list_share_links`, `revoke_share_link` and `redeem_share_link` exist (`20261205000600_sharing.sql`, `20261206000100_one_grant_path.sql`).
- Changes: `apps/web`, types in `packages/shared`, tests in `packages/db-tests`, and one change in `packages/sync` (see "When another tab is syncing").
- ply only, per `PLY.md`.

### What the server does

The design depends on these rules, which are already built and tested:

- `create_share_link` returns only the raw token, not the link's ID. `expires_at` is optional and must be in the future.
- `list_share_links` returns unrevoked links, oldest first, expired ones included.
- An expired link takes no new people. Those who joined keep their access.
- Revoking a link also revokes every live grant sourced from it. A grant whose role the owner has since changed is a direct grant, and stays.
- Redeeming never changes a direct grant and never lowers a role. It **does** give access back to someone who left or whose access was revoked.
- A revoked, expired or unknown token is `not_found`; a document in Trash is `trashed`; a purge that happens at the same moment is `purged`.

## Approaches

### Creating a link (maintainer, 2026-12-15: A)

|               | Approach                                      | Trade-off                                                                             |
| ------------- | --------------------------------------------- | ------------------------------------------------------------------------------------- |
| **A. Chosen** | **A `Create link` button that opens a form.** | The section stays short in a dialog that already holds three others. One more click.  |
| B. Rejected   | **The form always visible.**                  | Easier to see, but a permanent row of controls for something owners use occasionally. |

### Opening a link (maintainer, 2026-12-15: B)

|               | Approach                                             | Trade-off                                                                                     |
| ------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| A. Rejected   | **Join at once**, then show the document.            | Fewest clicks, but whichever account is signed in joins.                                      |
| **B. Chosen** | **Confirm first**, on a page that names the account. | Catches the wrong account. One more click for everyone, and the page can't name the document. |

### Expiry (maintainer, 2026-12-15: the owner picks)

Rejected: links that never expire (forgotten links keep working), and a fixed 30 days (long-lived links would need replacing every month).

### Keeping the link through sign-in (call, shown to the maintainer)

Chosen: the tab remembers it in `sessionStorage`, which survives the round trip to Google or GitHub. Rejected: carrying it in the sign-in redirect URL, which would expose the token to more services and could need new Supabase redirect settings.

## Design: the share dialog

```
Share links                                   [ Create link ]
Anyone who signs in through a link gets its role.
  Viewer link                                              ⋯
  Created Dec 15 · Expires Jan 14 · 3 joined
  Editor link                                              ⋯
  Created Nov 2 · Expired · 1 joined

after Create link:
  Role [ Viewer ⌄ ]   Expires [ In 30 days ⌄ ]
  [ Create ]  [ Cancel ]

after Create:
  [ https://coauthor.example/share#k3J…            ]  [ Copy link ]
  Copy it now. You won't be able to see it again.    [ Done ]
```

The section comes after Pending invites, for the owner only. It shows even with no links, since it holds `Create link` **(call)**.

### Creating

- `Create link` is replaced by the form, and focus moves to the role menu. `Cancel` brings the button back with focus on it.
- Both menus are the existing `Menu` with radio entries, like the collaborator role menu. Role starts at `Viewer` **(call)**: a link can spread, so it starts with the least access. Expiry offers `In 1 day`, `In 7 days`, `In 30 days` and `Never`.
- The expiry is the moment of pressing `Create` plus that many 24-hour periods, by the device's clock.
- While the call runs, a second press is ignored and the button stays enabled, so it keeps focus if the call fails.
- **On success** the form gives way to the new link: a read-only field with the whole URL, `Copy link` (focused), the note, and `Done`. `Created a viewer link` is announced, and the list reloads.
- `Copy link` reads `Copied` for about two seconds and announces `Copied the link`. If the browser refuses, the field is focused and selected, with `Couldn't copy. Copy it from here.`, as invites do.
- `Done` brings back `Create link`, with focus on it. Closing the dialog also discards the link. Neither warns **(call)**: nobody has joined through an uncopied link, and the owner can revoke it and create another.
- The URL is `{window.location.origin}/share#{token}`.

Errors show under the form, which keeps its choices **(call: the wording)**:

| Reason                         | Text                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `not_found`                    | `This document hasn't synced yet. Try again in a moment.`                      |
| `invalid`                      | `Couldn't create the link. Check this device's date and time, then try again.` |
| anything else, network failure | `Couldn't create the link. Try again.`                                         |

`invalid` can only mean an expiry in the past, so the device's clock is wrong. After any failure the list reloads too: if only the answer was lost, the link exists, and its row lets the owner revoke it.

### The list

- Each row: a link icon, `{Role} link`, then `Created {date} · Expires {date}`, `· Expired` or `· No expiry`, then `· {n} joined` when anyone has. The creation date is what tells two links with the same role apart.
- **How many joined** comes from this device: live, unrejected grants on the document whose `sourceLinkId` is the link's ID. It leaves out people who already had direct access and people whose role the owner has since changed, which are exactly the people a revoke spares.
- **An expired link nobody has joined through is hidden (call).** It can do nothing. An expired link with people stays, because revoking it is still a way to end their access.
- With no rows, only the heading, the note and the button show.

### Revoking a link

The "⋯" menu, `More actions for the {role} link created {date}`, holds `Revoke link` in the danger tone. It asks first, through `ConfirmDialog`, since people can lose access and unsynced edits:

- Title: `Revoke this {role} link?`
- Body when people have joined: `The link will stop working, and {n} people who joined through it will lose access right away. Changes they haven't synced yet won't be saved.` (`1 person who joined through it`.) The owner can change someone's role first to keep them, so a second line says: `To keep someone, change their role first.`
- Body when nobody has, as far as this device knows: `The link will stop working. Anyone who has just joined through it will lose access.`
- Buttons: `Revoke link` (danger) and `Cancel`, focus on `Cancel`.

On confirm: call `revoke_share_link`, drop the row, reload the list, ask for a sync so that the people leave People with access, and announce `Revoked the {role} link`. Focus moves to the next row's "⋯", else the previous row's, else `Create link`. A failure shows `Couldn't revoke the link. Try again.` in the row.

**While a role change is still syncing**, the link can't be revoked **(call, from the builder check)**. A role change is written here first and pushed later, and until the server has it, revoking the link would end that person's access too, and could cost them unsynced edits. So if any grant on the document has `syncState: 'pending'`, choosing `Revoke link` shows `Role changes are still syncing. Try again in a moment.` in the row instead of the confirmation. The same check runs again on confirm.

### Revoking a person while a link still works

A person whose access is revoked can open the link again and be back, because redeeming revives their grant. So 4.4's `Revoke access` confirmation gains a line when the loaded list has an unexpired link **(call)**: `A share link to this document still works, so {name} could join again. Revoke the link too to prevent that.` It applies however they first got access. When the list isn't loaded (offline, say), the line is left out.

### Data

- `useQuery` with the key `['list_share_links', userId, documentId]`, enabled only for the owner, online, with a session, as invites do. Creating and revoking call the RPCs directly; the token never enters a cache.
- It reloads after each action, on window focus, and once the document has first synced. `not_found` counts as an empty list, as for invites.
- **Offline or without a session:** a loaded list stays, and `Create link`, `Create` and `Revoke link` are disabled. Add people already says why. A link that was just created can still be copied.
- **Error with nothing loaded:** `Couldn't load share links.` and `Try again`, with `Create link` still available.
- If the user stops being the owner, the section goes, and any link it was showing with it.

## Design: the page a link opens

The route is `/share`, outside the signed-in layout, drawn as a centered card like the sign-in page.

```
            Open a shared document

  You're signed in as Ben Okafor
  ben@example.com

  Opening it adds the document to your list. People with
  access to it will see your name.

  [ Open document ]
  [ Sign out and use another account ]
  Go to your documents
```

### The token

- It sits after the `#`, which browsers don't send to the web host, so it stays out of Vercel's logs.
- On arrival the page stores it in `sessionStorage`. The URL's token wins over a stored one, and opening another link in the same tab replaces it.
- It then leaves the address bar. The tab forgets it when the document opens, when the server says the link is dead, and when the visitor chooses `Go to your documents`.
- If `sessionStorage` is blocked, the link still works for someone already signed in.

### Who is visiting

The first row that applies wins:

| Visitor                                                         | What happens                                                                                         |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| No token in the URL or the tab                                  | `This link is incomplete. Check that you copied all of it.`, with `Go to your documents`.            |
| No user on this device                                          | Sent to `/sign-in`, which says `Sign in to open the shared document.` in place of its usual line.    |
| Offline                                                         | The confirmation, with `Open document` disabled and `You're offline. Connect to open this document.` |
| Not known yet (Supabase hasn't said whether there is a session) | `Loading…`, until it has.                                                                            |
| The session has ended                                           | Sent to `/sign-in` the same way.                                                                     |
| Signed in                                                       | The confirmation above.                                                                              |

**Offline comes before an ended session (call, from the builder check).** Loading the page offline with an expired token looks to the app like a session that ended, but signing in can't work then. When the device comes back online, the page asks Supabase for the session again, which refreshes the token. If there is one, the app carries on as after a sign-in (session status, a sync, and open documents reconnecting) and the confirmation shows; if not, the visitor goes to `/sign-in`. For about a minute after a refresh that couldn't reach it, Supabase can't tell, so the page says `Reconnecting…` and keeps asking (from the branch review).

While a link is waiting, `/sign-in` sends a signed-in user to `/share` instead of home. That covers OAuth, which returns to `/sign-in?code=…`, and the development email form. A sign-in that fails or is cancelled keeps the link. Someone who abandons it and signs in later in the same tab sees the confirmation, and can decline.

### The account

- The name and email come from the Supabase session's user **(call)**, since that is the account that will get access. The local profile may not have synced yet after a first sign-in. The page shows them only once the local database belongs to the same user. Offline with no session, they come from the local profile.
- If there is no name, the email shows alone.
- **`Sign out and use another account`** signs the device out exactly as the account menu does, with the same refusal and message when changes haven't synced. The label says "sign out" because that clears this device's documents. Then `/sign-in` opens with the link kept. The next Google sign-in asks which account to use (`prompt=select_account`) **(call)**; otherwise Google can sign the person straight back in to the one they just left.

### Opening

On `Open document`:

1. Call `redeem_share_link`. The button stays, a second press is ignored, and the page says `Opening the document…` in a live region.
2. On success, ask for a sync. The link is kept until the document opens, so a reload while waiting can open it again (call, from writing the plan).
3. Wait until the document and the user's own live grant are in the local database, then replace this page with the document, so Back doesn't return to a used link. Going sooner would show "This document isn't on this device." Someone who already had the document goes straight there.
4. If that takes more than 10 seconds, add `This is taking longer than usual. The document will appear in your list when it's ready.` with `Go to your documents`, and keep waiting **(call)**.

Failures, by reason **(call: the wording)**:

| Reason                         | Text                                                                                                     | Afterwards                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `not_found`, `purged`          | `This link doesn't work. It may have been revoked or expired. Ask the person who sent it for a new one.` | Only `Go to your documents`             |
| `trashed`                      | `This document is in Trash, so it can't be opened. Ask its owner to restore it, then try again.`         | The link is kept; `Open document` stays |
| the session was refused        | none                                                                                                     | Sent to `/sign-in`, the link kept       |
| anything else, network failure | `Couldn't open the document. Try again.`                                                                 | The link is kept; `Open document` stays |

Trying again is safe: redeeming twice gives the same result.

**A refused session (call, from the builder check).** `/sign-in` sends away anyone whose session looks live, so the page first sets `hasSession` to `false` in this tab's session status. Without that, the two pages would send the visitor back and forth. The Supabase session itself is left alone, so other tabs aren't affected, and signing in again sets the status back.

### When another tab is syncing

This changes `packages/sync` (approved by the maintainer, 2026-12-15).

Only one tab syncs, and today `syncNow()` does nothing in any other tab. Opening a link from an email usually makes a new tab, often with coauthor already open in another, so the visitor would wait up to 30 seconds for that tab's next interval.

The change: `syncNow()` in a tab that isn't syncing asks the one that is, over a `BroadcastChannel` named after the database. That tab then runs as if `syncNow()` had been called there. `BroadcastChannel` is built into browsers, so there is no dependency. Nothing but the request is sent. Without the channel, it works as it does today.

It also removes the same wait after first sign-in, which the slice plan records under 5.1.

## Shared types

In `packages/shared`, beside the invite types: `ShareLinkRow` (every column `list_share_links` returns, never `token_hash`), `SHARE_LINK_ROW_KEYS`, and the camelCase `ShareLink`. The role type excludes `owner`.

## Phones

- In the dialog, the form's menus and buttons stack at full width, and the new link's field sits above its buttons. Everything that can be tapped is at least 44px tall.
- The page uses the sign-in card's phone layout.

## Tests

- **Dialog (Vitest and React Testing Library):** the form's defaults, and the arguments for each expiry, with `Never` sending none; a second press while creating; each error; the new link's URL, copying and its fallback; the token absent from the query cache and the list; rows, counts and the hidden expired link; the revoke confirmation with no, one and several people; focus after creating, cancelling and revoking; a failed revoke; a revoke refused while a grant is pending, both from the menu and on confirm; hidden for non-owners; offline with and without a loaded list; the extra line in 4.4's `Revoke access` confirmation, with a live link, with only an expired one, and with none loaded.
- **Page:** each row of "Who is visiting", in order; offline with an expired token, then online with and without a session to refresh; a refused session reaching the sign-in page and staying there; the link kept through sign-in, a failed sign-in and a sign-out; a new link in the same tab; nothing redeemed before `Open document`; waiting for both the document and the grant; already having the document; each failure and whether the link is kept; the 10-second text; signing out refused with unsynced changes.
- **Sign-in page:** its line while a link is waiting; a signed-in user goes to `/share` with one waiting and home without; the Google account prompt only after `Sign out and use another account`.
- **`packages/sync`:** `syncNow()` in a worker without the lock makes the one with it run; no run when the user has signed out; nothing breaks without `BroadcastChannel`.
- **Database:** `list_share_links` rows have exactly `SHARE_LINK_ROW_KEYS`.
- **Playwright:** the owner creates an editor link; a signed-out second user opens it, signs in, confirms and edits the document; the owner sees them under People with access and revokes the link; the second user loses access, and the link no longer works.

## Left to the builder

- File and component names, and what to share with the invites code (`Copied` timing, focus after a row goes, the query hook).
- Spacing and sizes within the design system; date formats, matching the invite rows.
- How the tab's stored link is represented, including that the next sign-in should ask for an account.

## Maintainer actions

None to deploy: no migration and no new settings. `/share` is served by the existing catch-all rewrite, and sign-in still returns to `/sign-in`.

## Follow-ups for later tasks

- **6.1 (Electron shell):** the copied link needs the web app's address from configuration, since the desktop origin is `app://`. Already recorded on 6.1 by 4.5.
- **5.1:** its two-tab Playwright test should cover the `packages/sync` change, which also fixes the 30-second first pull noted there.
