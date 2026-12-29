# Resuming at Once After a Server Restart Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After the collab server restarts, open documents show offline and resume as soon as the socket reconnects, instead of saying "Can't reach the server" for 5 seconds.

**Architecture:** `destroy()` in `apps/server/src/server.ts` stops accepting connections and closes the open documents' sockets before Hocuspocus's own shutdown, which then sends no "Reset Connection". The app already handles a closed socket as offline, so its code doesn't change; live tests pin that.

**Tech Stack:** TypeScript, Hocuspocus 4.9.0, Vitest, local Supabase.

**Spec:** `docs/superpowers/specs/2026-12-28-server-restart-design.md`

## Global Constraints

- No dependency, migration, document schema or Electron change.
- No change to the app's source under `apps/web/src`, tests aside.
- Sockets close with code 1012 and the reason "Service Restart".
- "Reset Connection" stays an unknown reason to the app: `unavailable`, then a retry on the delays.
- Tests: no fixed waits; before asserting that something is absent, wait for a sign that it could have appeared.
- The tests need `pnpm supabase start`. Only one test run that uses the local Supabase at a time.

## Review Focus

- An app that reconnects while the old server is still storing: it isn't admitted there. Task 1.
- Content and comments share one socket: it is closed once, and both go offline. Task 1.
- An edit the server had not stored yet when it shut down: stored. Task 1.
- An edit made while the server is down: on the server after it resumes. Task 2.
- A "Reset Connection" with the socket still up: still waits its retry delay. Task 2.

---

### Task 1: The server closes its sockets first

**Files:**

- Modify: `apps/server/src/server.ts` (`destroy()`, and its comment in `CollabServer`)
- Test: `apps/server/src/server.test.ts` (beside `destroy flushes pending stores`)

**Interfaces — Produces:** `CollabServer.destroy(): Promise<void>`, unchanged in signature. Apps with an admitted document see their socket close with code 1012.

- [ ] **Step 1: Write the failing tests**

Both pass one `HocuspocusProviderWebsocket` as `connect`'s `socket` option and push it to `open`. Its URL needs `?schemaVersion=${CONTENT_SCHEMA_VERSION}`, as in `connect`.

`it('destroy closes the sockets, not each document')`: debounce 60 s; `doc:${docId}` and `doc:${docId}:comments` as the owner on one socket; collect the socket's `close` event codes with `socket.on('close', ({ event }) => codes.push(event.code))`. Once both are synced, insert `'unsaved'` in the content and wait until the server's document has it. After `await server!.destroy()`:

```ts
await vi.waitFor(() => expect(codes[0]).toBe(1012));
expect(codes.filter((code) => code === 1012)).toHaveLength(1);
expect(content.closes).toEqual([]);
expect(comments.closes).toEqual([]);
expect(await storedText(docId)).toBe('unsaved');
```

`it('a server shutting down admits nobody')`: a socket with `delay: 50, minDelay: 50, maxDelay: 50`; two extensions pushed onto `server!.hocuspocus.configuration.extensions`: `onStoreDocument` waits on a promise the test releases, and `onConnect` counts. With one synced client, set the count to 0, insert text, wait until the server's document has it, and call `destroy()` without awaiting it:

```ts
// The first close is the shutdown; the next is a reconnect the server didn't take.
await vi.waitFor(() => expect(codes.length).toBeGreaterThan(1));
expect(codes[0]).toBe(1012);
expect(asked).toBe(0);
release();
await stopping;
```

Release in a `finally`, so a failure doesn't hang `afterEach`.

- [ ] **Step 2: Run them to make sure they fail**

Run: `pnpm --filter @coauthor/server exec vitest run src/server.test.ts -t "destroy closes the sockets|shutting down"`
Expected: both FAIL waiting for a socket close; the socket stays open today.

- [ ] **Step 3: Implement**

In `destroy()`, when `listening`, before `server.destroy()`: call `server.httpServer.close()`, then close each distinct `connection.webSocket` over every document in `server.hocuspocus.documents` (`getConnections()`), collected in a `Set` first because closing changes those lists. Hocuspocus calls `httpServer.close()` again, which is harmless without a callback. Comment why: Hocuspocus closes each document but leaves the socket open until the process ends, which the app can't tell from an error.

Update the comment on `CollabServer.destroy` to say that sockets close first.

- [ ] **Step 4: Run the server's tests**

Run: `pnpm --filter @coauthor/server test`
Expected: PASS, `destroy flushes pending stores` and `destroy stops listening` included.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/server.ts apps/server/src/server.test.ts
git commit -m "fix(server): shutting down closes the sockets first, so apps resume at once"
```

---

### Task 2: The app resumes at once, and still waits after an error

**Files:**

- Test: `apps/web/src/content/content-connection.live.test.ts`
- Modify: `apps/web/src/content/content-manager.live.test.ts` (the comment in `stop`)
- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`, `docs/superpowers/specs/2026-12-14-access-changes-design.md`

**Interfaces — Consumes:** Task 1's `destroy()`. The file's own `startServer`, `connect`, `recordStates`, `until`, `expectOnServer`.

- [ ] **Step 1: Write the restart test**

`test('after a server restart it resumes with the socket, without a retry delay')`: `retryDelays: [60_000]`, so only the socket can bring it back within the test. Once synced, record the states, stop the server with `await cleanups.shift()?.()` (its cleanup is the first, as in `an unavailable server is retried until it answers`), wait for `offline`, insert `'while it was down'`, and start a server on the same port:

```ts
await until(connection, isSynced);
expect(states.map((s) => s.kind)).not.toContain('unavailable');
await expectOnServer(port, documentId, 'while it was down');
```

- [ ] **Step 2: Extend the unknown-close test**

Turn `an unknown server close retries as unavailable` into a `test.each` over `'Server closed the connection'` and `'Reset Connection'`. Its assertions stay.

- [ ] **Step 3: Run them, and check that the restart test can fail**

Run: `pnpm --filter @coauthor/web exec vitest run src/content/content-connection.live.test.ts`
Expected: PASS. Then take Task 1's lines out of `destroy()` for one run: the restart test must FAIL. Put them back and run again: PASS.

- [ ] **Step 4: Run the restart test 10 times**

Run: `for i in $(seq 10); do pnpm --filter @coauthor/web exec vitest run src/content/content-connection.live.test.ts -t "server restart|unknown server close" || break; done`
Expected: 10 passes.

- [ ] **Step 5: Correct what the comments and docs say**

- `content-manager.live.test.ts`, `stop`: destroying an in-process server now leaves open only the sockets on which nothing was admitted.
- Access changes design, the "any reason the app doesn't know" bullet: add that since 5.11 a shutdown closes the sockets first, so "Reset Connection" there means an error.
- Slice plan, row 5.11: add `**Done <date>** ([design](2026-12-28-server-restart-design.md)):` and one sentence on what changed.

- [ ] **Step 6: Run every check**

Run: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/content docs/superpowers/specs
git commit -m "test(web), docs: a server restart resumes at once (5.11)"
```
