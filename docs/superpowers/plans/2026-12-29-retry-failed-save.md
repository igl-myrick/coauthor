# Retry a Failed Save Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A save that fails is tried again until it works, and a shutdown never waits longer than 25 seconds.

**Architecture:** The Database extension's `store` schedules the save again through Hocuspocus's own debouncer when it fails. `destroy()` races Hocuspocus's shutdown against a deadline.

**Tech Stack:** Hocuspocus 4.9.0, postgres.js, Vitest against local Supabase. No new dependency, no migration.

**Spec:** `docs/superpowers/specs/2026-12-29-retry-failed-save-design.md`

## Global Constraints

- Retry after the configured `debounce`; no delays of its own.
- Shutdown limit: 25,000 ms from the call to `destroy()`.
- Tests wait for results, never for a length of time.

## Review Focus

- A save still running, not failing, when the limit comes.
- A document trashed or purged while its save waits to be retried: the retry stores nothing and ends.
- Someone reopening a document whose save is waiting: they get the document in memory.
- Retries after `destroy()` has given up: none may keep running.

---

### Task 1: Retry

**Files:** Modify `apps/server/src/server.ts`, `apps/server/src/config.ts`. Test: `apps/server/src/server.test.ts`.

**Produces:** `testHooks.failSave?: () => boolean`, which makes a save throw while it returns true.

- [ ] Add `failSave` to the config and the store. Write the tests `a save that fails`: stored after the last person leaves; stored when the last person's leaving started it; stored with a later edit; tried again during a shutdown. Extend the lost-connection test to expect the edit stored.
- [ ] Run them. Expected: they fail, with nothing stored or a timeout.
- [ ] On an error, call `instance.storeDocumentHooks(document, payload)` without the encoded `state`, then rethrow.
- [ ] Run them. Expected: pass. Commit.

### Task 2: Shutdown limit

**Files:** the same.

**Produces:** `ServerConfig.shutdownLimitMs?: number`, default `DEFAULT_SHUTDOWN_LIMIT_MS = 25_000`.

- [ ] Write the test: saves always fail, limit 300 ms; `destroy()` resolves and the log names the document.
- [ ] Run it. Expected: timeout.
- [ ] Race `server.destroy()` against the deadline. At the limit, log the names in `hocuspocus.documents` and stop scheduling retries.
- [ ] Run it. Expected: pass. Commit.

### Task 3: Docs and checks

- [ ] Update the architecture spec §7.2, the 5.14 design's limit, and slice plan row 5.15.
- [ ] Repeat the new tests 10 times; run typecheck, lint, format and the full `pnpm test`; review the branch.
