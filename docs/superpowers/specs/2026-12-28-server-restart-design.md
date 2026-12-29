# Resuming at once after a server restart (task 5.11)

Status: approved by the maintainer · 2026-12-28

**(call)** marks a decision the author made, not the maintainer. Builds on the [access changes design](2026-12-14-access-changes-design.md).

## Why

When the collab server restarts or deploys, every open document says "Can't reach the server" and waits 5 seconds before syncing again. A restart should look like going briefly offline.

On shutdown, Hocuspocus sends each open document a Close with the reason "Reset Connection", but leaves the shared socket open until the process exits. The app doesn't know that reason, so it treats it as `unavailable`: it drops the document's provider and waits out a retry delay. With the provider gone, it doesn't notice when the socket closes and reconnects.

Hocuspocus sends the same reason when handling a message throws. There the wait is right: reconnecting at once could loop.

## Goals

- After a restart, open documents show offline, then resume as soon as the socket reconnects.
- A "Reset Connection" that isn't a restart still waits its retry delay.
- Shutdown still stores every pending change.

## Non-goals

- Two servers running at once during a deploy, and one overwriting the other's saves: task 5.14.
- A crash. The sockets end with the process, which already shows as offline.

## Anti-goals

- A guessed wait in the app to tell a restart from an error.

## Approaches (maintainer picked A, 2026-12-28)

|                                          | How                                                                     | Trade-off                                                         |
| ---------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **A. Close the sockets first (chosen)**  | The server closes the sockets before Hocuspocus closes the documents.   | Server only, and helps apps that haven't updated.                 |
| B. The app waits for the socket to close | On "Reset Connection", wait briefly before deciding what it was.        | Needs a guessed time, and only helps updated apps.                |
| C. A "restarting" reason                 | The server names the restart, and the app waits for the socket to drop. | Changes both sides, and the app still has to wait for the socket. |

## Design

`destroy()` in `apps/server/src/server.ts`, when the server is listening, does this before Hocuspocus's own shutdown:

1. Closes the socket of every open document, once per socket, with code 1012, "Service Restart" **(call)**.
2. From then on, closes the socket of anyone still being admitted, as soon as they are (added from the review, 2026-12-28). Left connected, they kept the server from finishing until the host killed it.

Hocuspocus's shutdown then runs as before, in the same step, starting by taking no new connections. It sends no Close on a socket that is closing, stores what is pending and waits for every document to unload.

The app doesn't change. A closed socket already shows as offline, and the socket reconnects after about a second, then keeps trying with growing delays.

A throwaway script against Hocuspocus 4.9.0 confirmed this order: two documents on one socket went offline within 2 ms, neither received "Reset Connection", and the pending edit was stored.

**Not covered (call):** a socket with no open document (none admitted, or all of them closed since) is not closed early. It ends with the process, as today, and shows as offline then.

## Tests

- **Server:** shutdown closes a socket shared by two documents, sends neither a Close, and stores a pending edit. An app that reconnects while the server is still storing isn't admitted, and one that was being admitted as it shut down is sent away.
- **Web, live against a real server:** with a retry delay of a minute, a restart shows offline, never `unavailable`, and the document resumes with an edit made meanwhile. "Reset Connection" on its own still shows `unavailable`.
- **No Playwright test (call):** the live tests cover the app's connection against a real server, and the status line's words are already tested.

## Release

The release that ships this still shows the old behaviour once, because the old server is the one shutting down.

No dependency, migration, document schema or Electron change.
