# Old tabs after a database upgrade (task 5.10)

Approved by the maintainer, 2026-12-23. Split out of 5.8, and released before it: 5.8 adds the next Dexie version, and only tabs that already have this fix are protected.

## Why

When a newer app upgrades the local database, older code must stop using it. Today it doesn't, in two cases (both reproduced with `fake-indexeddb`):

1. **A tab open during the upgrade.** Dexie closes its connection, then reopens it on the next read or write, and the old code carries on.
2. **An old app loaded after the upgrade** (from a browser cache, or later the PWA's). Dexie opens the newer database without complaint.

## What happens instead

In both cases the tab, for good:

- closes the database, and never reopens it;
- stops its sync worker, which releases the sync lock so an updated tab can sync;
- closes every open document and its connection;
- replaces the whole screen, signed in or not, with:

> **coauthor has been updated**
>
> Reload this tab to keep working. Your saved changes are kept.
>
> [ Reload ]

Focus moves to the heading, so a screen reader reads it. Reload is the only action.

## Rules

- An upgrade means a higher Dexie version than this app declares. IndexedDB stores Dexie's version times ten, so compare whole Dexie versions: `Math.floor(native / 10) > declared`. Dexie can raise the last digit by itself, and that is not an upgrade.
- Deleting the database is not an upgrade. Dexie's own handling stays.
- Writes already under way finish before the database closes.

## Known costs

- Anything typed but not saved is lost in that tab: an unposted comment, or a title still being edited. Document text is saved as it is typed.
- If Reload brings back the old app, the same screen returns. 5.5 (PWA) must make its Update action get past that.

## Approaches

- **A screen that asks for a reload (chosen).** Every list and document reads from the closed database, so nothing behind a banner would work.
- **Reload automatically.** `CLAUDE.md` forbids it: it interrupts people mid-edit.
- **Make the updated tab wait until old ones close.** A forgotten tab would block the one in use.

## Scope

Detection in `packages/sync`; the shutdown and the screen in `apps/web`. No migration, dependency or new Dexie version.

## Tests

- `packages/sync`: both cases, a write under way, the last-digit rule, and deletion.
- `apps/web`: the shutdown, and the screen in the whole app for both cases.
- Playwright (Chromium, Firefox, WebKit): a document is open while another tab upgrades the database.

## Left to the builder

File layout and CSS, within the design system.
