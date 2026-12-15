# Invites (task 4.5): design

Status: approved by the maintainer · 2026-12-15 · builder check answered 2026-12-15

This is task 4.5 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`), extending the share dialog from 2.4 (`docs/superpowers/specs/2026-12-09-share-dialog-design.md`), 4.4 (`docs/superpowers/specs/2026-12-14-managing-collaborators-design.md`) and the role menus (`docs/superpowers/specs/2026-12-14-role-picker-menus-design.md`). "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`. Terms follow `GLOSSARY.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

Today an owner can share only with people who already have an account. Typing anyone else's email says "No one found". With invites, the owner types the email, picks a role, and the person gets access when they first sign in with that address.

coauthor sends no email (the spec's non-goals), so the owner tells the person. The address must match the one their Google or GitHub account uses; if it doesn't, they get a new account with an empty document list and no explanation. The app therefore hands the owner a message that names the address to use (maintainer, 2026-12-15).

### The whole path

1. The owner types `ana@example.com` in Add people. No account has it, so the result offers `Invite`. They choose `Invite as editor`.
2. The invite appears under Pending invites. The owner presses `Copy message` and sends it to Ana however they like.
3. Ana signs in normally with an account that uses that address. There is no invite code or special link.
4. `accept_pending_invites()` turns the invite into a grant, the app syncs, and the document appears in her list. On the owner's side she moves from Pending invites to People with access.

## Goals

- Invite from the search field, with a role.
- List pending invites, with their role and expiry. Copy a message for each, revoke it, or renew an expired one.
- A newly invited user sees the document promptly after sign-in, not at the next 30-second sync.
- Shared types for the invite RPC payloads in `packages/shared`, checked against the database (slice plan, 4.5).
- Phone layouts for all of it (design system §4.5).

## Non-goals

- Sending email, or opening the owner's mail app.
- Share links (4.6). They cover inviting someone whose address the owner doesn't know.
- Changing a pending invite's role in place. The owner revokes and invites again (maintainer, 2026-12-15).
- Showing invites to non-owners (the RPC is owner only).
- Telling an invitee who signed in with the wrong address. Nothing connects that account to the invite.

## Anti-goals

- Putting invites in Dexie, the outbox or the Zustand store. They are online-only data, owned by TanStack Query.
- Choosing `create_invite` to add someone the search shows has an account. It would skip the outbox that `shareDocument` uses. (It can still add someone whose account the search hadn't found; see "When the person already has an account".)
- Showing an invited person among People with access. They have none yet.
- Saying or implying that coauthor notified the person.

## Constraints

- No new dependency, no migration, no content schema change. `create_invite`, `list_invites`, `revoke_invite` and `accept_pending_invites` exist (`20261205000600_sharing.sql`).
- Changes: `apps/web` (the share dialog, and the sign-in follow-up below), types in `packages/shared`, and tests in `packages/db-tests`.
- ply only, per `PLY.md`.

## Approaches

### What the owner passes on (maintainer, 2026-12-15: A)

|               | Approach                                                         | Trade-off                                                                                  |
| ------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **A. Chosen** | **A `Copy message` button on each invite.**                      | One more control per row, but the message tells the invitee which address to sign in with. |
| B. Rejected   | **A note in the dialog** reminding the owner to tell the person. | Simpler, but the owner must write the message and remember to mention the address.         |

### Where inviting lives (maintainer, 2026-12-15: A)

|               | Approach                                                              | Trade-off                                                                                                                                  |
| ------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. Chosen** | **In the search results:** an email with no account offers `Invite`.  | One field for everyone; the owner needn't know who has an account. Hidden until a full email is typed, so the no-results text mentions it. |
| B. Rejected   | **A separate "Invite by email" form** under the search.               | Easy to see, but two places to type an email, and it crowds the dialog again after the role menus made room.                               |
| C. Rejected   | **Send every typed email to `create_invite`**, which also adds users. | One path, but adding an existing user would skip the outbox.                                                                               |

## Design

```
Add people
[ ana@example.com                ]

  ana@example.com                 [ Invite ⌄ ]
  No account yet

People with access
  You                                    Owner
  Ben                           Editor ⌄   ⋯

Pending invites
coauthor doesn't send emails. Copy the message and send it yourself.
  ana@example.com
  Editor · Expires Jan 14   [ Copy message ]  ⋯
  cy@example.com
  Viewer · Expired          [ Invite again ]  ⋯
```

### Inviting

- **When it shows.** The search for the current text has succeeded (not stale), the trimmed text is a complete email, and no result has exactly that email, ignoring case. The invite row comes after any partial matches. "Complete" means one `@`, no spaces, a dot inside the domain, and none of the punctuation that comes with an address pasted from a list (`ana@example.com,`, `<…>`, `mailto:`) **(call)**: stricter than the server, so `ana@exam` offers nothing while the owner is typing.
- **The row.** The address, `No account yet`, and an `Invite` button styled like `Add`, opening the same `Menu`: `Invite as editor`, `Invite as commenter`, `Invite as viewer`. The button's accessible name is `Invite {email}`.
- **Already invited.** If the address has a pending, unexpired invite, the row shows `Invited` instead of the button. With an expired one, it shows the button: `create_invite` renews the existing row for 30 days. While the pending list is loading or has failed, the button shows **(call)**: inviting again is harmless, since it updates the same row.
- **The owner's own address** gets `That's your own email address.` and no button **(call)**. `search_profiles` leaves out the searcher, so it would otherwise look like an address with no account. The owner's address comes from their own profile in Dexie.
- **No results and not a complete email:** `No one found. To share with someone new, type their full email address.` This replaces 2.4's text.
- **On choosing a role:** call `create_invite`, then refetch the pending list, clear the field, keep focus in it, and announce `Invited {email} as {role}`. While the call runs, a second choice is ignored and the button stays enabled, as `Add` does, so it keeps focus if the call fails.

### When the person already has an account

An invite is normally closed by being accepted. That doesn't happen if, say, Ana signs up after her invite expired: the invite stays, and `create_invite` then adds her directly (`kind: 'grant'`) without closing it. Adding her from the search doesn't close it either. So **(call, from the builder check)**:

- **On a `kind: 'grant'` answer**, from `Invite` or `Invite again`: announce `Added {email} as {role}`, close her old invite if the list has one (`revoke_invite`), invalidate the searches and the pending list, and sync now, so that she appears under People with access without waiting for the 30-second interval.
- **After adding someone from the search** whose address has a pending invite, close that invite too.
- **Closing is best effort.** If it fails, only a console warning says so; the person was still added.
- **A pending invite is hidden while a collaborator has its address** (ignoring case; a rejected grant doesn't count). This covers a failed close, and keeps `Invite again` from overwriting the role of someone who already has access.

Syncing now needs a `syncNow` function in the router context, which `main.tsx` supplies from the sync worker.

### Errors when inviting

Shown where a failed add is shown today, by the RPC's reason (`error.message`) **(call: the wording)**:

| Reason                         | Text                                                                    |
| ------------------------------ | ----------------------------------------------------------------------- |
| `not_found`                    | `This document hasn't synced yet. Try again in a moment.`               |
| `invalid`                      | `That email address doesn't look right.`                                |
| `owner_rule`                   | `That's your own email address.`                                        |
| `ambiguous_email`              | `More than one account uses that address. Search again and choose one.` |
| anything else, network failure | `Couldn't invite {email}. Try again.`                                   |

`not_found` is what the server says about a document created on this device whose `document.create` hasn't been pushed. `forbidden`, `trashed` and `purged` need no text of their own: the next pull closes the dialog or switches its mode.

### Pending invites

- A section under People with access, for the owner only. It is not shown when there are no pending invites **(call)**. Order: as `list_invites` returns them, oldest first.
- Under its heading: `coauthor doesn't send emails. Copy the message and send it yourself.`
- Each row: a neutral avatar, the address, and `{Role} · Expires {date}`, or `{Role} · Expired` once `expires_at` has passed by the device's clock. `list_invites` includes expired invites.
- **`Copy message`** (unexpired rows): copies the message below. The button reads `Copied` for about two seconds, and `Copied the message for {email}` is announced **(call)**. If the browser refuses, the row shows the message in a read-only text field, selected, with `Couldn't copy. Copy it from here.` **(call)**.
- **`Invite again`** (expired rows) takes its place: `create_invite` with the same address and role. It renews the invite for 30 days, which moves it to the end of the list, and announces `Invited {email} as {role}`; or it adds the person, as above.
- **The "⋯" menu**, `More actions for {email}`, holds `Revoke invite` in the danger tone. It acts at once, without a confirmation, because nobody loses access or work (maintainer, 2026-12-15). Then it refetches, announces `Revoked the invite for {email}`, and moves focus to the next row's first button, else the previous row's, else the search field.
- A failed action announces and shows `Couldn't … Try again.` in the row.

### The message

> I've shared "Trip plan" with you on coauthor. Sign in at https://coauthor.example with a Google or GitHub account that uses ana@example.com, and you'll find it in your documents. This invite expires on January 14, 2027.

- For an untitled document, it starts `I've shared a document with you on coauthor.`
- The address of the app is `window.location.origin` **(call)**. The desktop app has no web origin; see Follow-ups.
- It names the address because a mismatch is the likeliest way for an invite to fail. It doesn't link to the document: before sign-in the link would add nothing, and afterwards the document is in the list **(call)**.

### Data

- `useQuery` with the key `['list_invites', userId, documentId]`, enabled only for the owner, online, with a session. The user ID is in the key for the reason 2.4 gives.
- It refetches after each invite action, when the window regains focus (TanStack Query's default), and when the document's collaborators on this device change **(call)**. The last is how an accepted invite leaves the list as the person appears under People with access.
- **Offline, or without a session:** an already loaded list stays. `Copy message` works; `Invite again` and `Revoke invite` are disabled. With nothing loaded, the section is not shown; Add people already says why it is disabled.
- **Loading:** nothing is shown. **Error with nothing loaded:** the heading with `Couldn't load pending invites.` and a `Try again` button.
- **A document the server doesn't have yet** (its create is waiting or was rejected) makes `list_invites` raise `not_found`. That counts as an empty list, not an error, and the list is fetched again once the document has synced **(call, from the builder check)**.
- Revoking an invite that was accepted a moment ago succeeds on the server and changes nothing: the person keeps their access and appears under People with access, where the owner can revoke it. Accepted as is **(call)**.

### After the invitee signs in

`startAuthSession` opens the app and starts a sync, then calls `accept_pending_invites()`. The sync can finish before the invites are accepted, and nothing syncs afterwards, so a new user can look at an empty list until the 30-second interval. (Found by reading `apps/web/src/auth/session.ts` and `main.tsx`.)

The fix: `AuthSessionEvents` gains `onInvitesAccepted(count)`, called when the RPC returns more than zero, and `main.tsx` answers with `syncWorker?.syncNow()`. With another tab holding the sync lock, that tab still syncs on its own interval; that case is 5.1's.

### Shared types

In `packages/shared`, beside the `search_profiles` types: `InviteRow` (every column `list_invites` returns) with `INVITE_ROW_KEYS`, its camelCase `Invite`, and `CreateInviteResult` (`{ kind: 'grant', grant_id } | { kind: 'invite', invite_id }`). The role type excludes `owner`. `packages/db-tests` uses them in place of its own `InviteResult`.

### Phones

As collaborator rows do: the address and its details on the first lines, the buttons on the next, at least 44px tall. The menus are the existing bottom sheet.

## Tests

- **Vitest and React Testing Library:** when the invite row shows (complete and partial emails, stale results, exact match in another case, own address, already invited, expired); a role choice calls `create_invite` with the right arguments; each error text; the `kind: 'grant'` answer from both buttons (old invite closed, sync asked for, and a failed close); a search add closing a pending invite; a pending invite hidden while a collaborator has its address; `not_found` as an empty list; pending rows, expiry and order; copying, its message (titled and untitled) and the fallback; revoke and where focus goes; invite again; hidden for non-owners; offline with and without a loaded list; refetch when collaborators change.
- **`startAuthSession`:** `onInvitesAccepted` is called with a positive count, and not for zero or an error.
- **Database tests:** `list_invites` rows have exactly `INVITE_ROW_KEYS`; both `create_invite` results match `CreateInviteResult`.
- **Playwright:** the owner invites an address with no account; a new user signs up with it in a second browser context and opens the document; the owner's dialog then shows them under People with access and no pending invite.

## Left to the builder

- File and component names in `apps/web/src/sharing`, and how `AddPeople` splits.
- Spacing and sizes within the design system; how dates are formatted.

## Maintainer actions

None: no migration, no dependency, no schema change.

## Follow-ups for later tasks

- **6.1 (Electron shell):** `window.location.origin` is `app://…` on desktop, so the copied message needs the web app's address from configuration. 4.6's share links need the same.
