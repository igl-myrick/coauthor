# Skeleton End-to-End Test Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Playwright test proving milestone 2 (A signs in, creates, shares with B as editor, both edit live), a Firefox check of choosing Share with Space, and a CI job running both.

**Architecture:** Playwright's global setup checks local Supabase, turns on the `collab_server` login, creates two users and starts the collab server in-process on port 1299. Playwright's `webServer` runs `vite dev` on port 5199 pointed at it. Tests drive the real UI by role and accessible name.

**Tech Stack:** `@playwright/test` 1.65.2 (Chromium, Firefox), Vite dev server, `createCollabServer` from `@coauthor/server`, local Supabase, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-09-skeleton-e2e-design.md`

## Global Constraints

- Only new dependency: `@playwright/test` pinned at `1.65.2`, in `apps/web` devDependencies. Browsers: `chromium firefox`.
- The web app under test is `vite dev` (email sign-in exists only when `import.meta.env.DEV`). Never add a test-only path to production builds; `apps/web/src/auth/production-build.test.ts` stays unchanged.
- Ports: web `5199` (`--strictPort`), collab server `127.0.0.1:1299`. `reuseExistingServer: false`.
- No fixed-time waits (`waitForTimeout` is banned). Every wait targets something on screen. Sync-dependent waits use a 45 s timeout (one 30 s pull plus margin).
- Retries: `process.env.CI ? 1 : 0`. Traces `on-first-retry`.
- Local Supabase only. Error text when it's down: `Local Supabase is not running. Run: pnpm supabase start`.
- Documents and grants are created through the UI only; auth users through the admin API only.
- CI actions pinned by commit SHA, no secrets, no `supabase link` / `db push`.
- `pnpm test` is unchanged; e2e runs only via `pnpm test:e2e`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Local Supabase down or behind migrations** → setup fails fast with the exact message, not a 60 s web-server timeout. Pinned in Task 1 (unit test of the check) and verified by hand in Task 2.
2. **A developer's `apps/web/.env.local` points elsewhere** (another collab URL or key) → the e2e run still uses 1299 and the local keys. Pinned in Task 2 by asserting the page's collab URL.
3. **B's first pull runs before A's grant is pushed** → B's list still shows the document within one sync (focus or 30 s pull), not a flaky miss. Task 3 waits for A's status to report everything saved before B signs in, and B's wait uses 45 s.
4. **A port already taken (5199 or 1299)** → a clear failure naming the port, never silently testing another server. Task 2 uses `--strictPort` and lets `listen` throw.
5. **The same email searched twice across runs** → unique emails per run, so search returns exactly one result. Task 2's user factory.

---

### Task 1: Local-stack helpers outside Vitest

**Files:**

- Create: `apps/server/src/test/local-stack.ts`
- Create: `apps/server/src/test/local-stack.test.ts`
- Modify: `apps/server/src/test/global-setup.ts` (use the new helpers; behaviour unchanged)
- Modify: `apps/server/src/test/local.ts` (`createAuthUser` delegates to `createConfirmedUser`)
- Modify: `apps/server/package.json` `exports`: add `"./local-stack": "./src/test/local-stack.ts"`

**Interfaces:**

- Produces (no `vitest` import anywhere in `local-stack.ts`):
  - `ADMIN_DATABASE_URL: string` (`SUPABASE_DB_URL` env or `postgresql://postgres:postgres@127.0.0.1:54322/postgres`)
  - `type LocalProject = { supabaseUrl: string; anonKey: string; publishableKey: string; serviceRoleKey: string }`
  - `parseStatusEnv(output: string): LocalProject` — throws `Could not read the local project keys from \`supabase status\`.`when any is missing. Reads`API_URL`, `ANON_KEY`, `PUBLISHABLE_KEY`, `SERVICE_ROLE_KEY`.
  - `localProject(): LocalProject` — env first (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`), else `parseStatusEnv` of `pnpm exec supabase status -o env`.
  - `checkLocalDatabase(adminDatabaseUrl: string): Promise<void>` — the two existing checks and messages, moved.
  - `serverDatabaseUrlFor(adminDatabaseUrl: string): string`
  - `createConfirmedUser(project: LocalProject, options: { email: string; password: string; displayName: string }): Promise<string>` — admin API, `email_confirm: true`, `user_metadata.full_name = displayName`; returns the user ID.
  - re-export `enableLocalLogin`.

- [ ] **Step 1: Write the failing tests** in `local-stack.test.ts`:
  - `parseStatusEnv reads the four values`: input with `API_URL="http://127.0.0.1:54321"`, `ANON_KEY="a"`, `PUBLISHABLE_KEY="p"`, `SERVICE_ROLE_KEY="s"` lines → `{ supabaseUrl: 'http://127.0.0.1:54321', anonKey: 'a', publishableKey: 'p', serviceRoleKey: 's' }`.
  - `parseStatusEnv refuses output without the publishable key` → throws the message above.
  - `checkLocalDatabase names the fix when Postgres is unreachable`: `checkLocalDatabase('postgresql://postgres:postgres@127.0.0.1:1/postgres')` rejects with `Local Supabase is not running. Run: pnpm supabase start`.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/server exec vitest run src/test/local-stack.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `local-stack.ts` by moving code out of `global-setup.ts`; make `global-setup.ts` and `local.ts` call it.
- [ ] **Step 4: Run** `pnpm --filter @coauthor/server test` (Supabase running) — Expected: all server tests pass, including the 3 new ones.
- [ ] **Step 5: Commit** `test(server): local-stack helpers usable outside Vitest`.

### Task 2: Playwright, config, setup and a sign-in smoke test

**Files:**

- Modify: `apps/web/package.json` (devDependency `@playwright/test: 1.65.2`; script `"test:e2e": "playwright test"`)
- Create: `apps/web/playwright.config.ts`
- Create: `apps/web/e2e/global-setup.ts`, `apps/web/e2e/users.ts`, `apps/web/e2e/app.ts`, `apps/web/e2e/smoke.e2e.ts`
- Create: `apps/web/e2e/tsconfig.json` (or extend `apps/web/tsconfig.json` `include` with `e2e`, `playwright.config.ts`) so `pnpm typecheck` covers them
- Modify: `.gitignore` (`apps/web/test-results/`, `apps/web/playwright-report/`)
- Modify: `turbo.json` `test:e2e`: pass through `CI` (and the `SUPABASE_*` env vars) if Turborepo's env mode would drop them

**Interfaces:**

- Consumes: Task 1's `local-stack` exports; `createCollabServer` from `@coauthor/server`.
- Produces:
  - `E2E_WEB_PORT = 5199`, `E2E_COLLAB_PORT = 1299` (exported from `e2e/ports.ts` or the config).
  - `e2e/users.ts`: `type TestUser = { email: string; password: string; displayName: string }`; `readUsers(): { ana: TestUser; ben: TestUser }` — global setup creates them (emails `e2e-<random>@example.com`, display names `Ana E2E`, `Ben E2E`) and writes them to `apps/web/test-results/.e2e-users.json`; `readUsers` reads that file.
  - `e2e/app.ts`: `signIn(page: Page, user: TestUser): Promise<void>` (goto `/`, fill `Email` and `Password`, click `Sign in with email`, wait for heading `All documents`); `createDocument(page: Page, title: string): Promise<void>` (click `New document`, fill textbox `Title`).
- Config: projects `chromium` (`testMatch: ['smoke.e2e.ts', 'skeleton.e2e.ts']`) and `firefox` (`testMatch: 'share-space-key.e2e.ts'`); `webServer.command = 'pnpm exec vite --port 5199 --strictPort'`, `url: 'http://127.0.0.1:5199'`, env `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` from `localProject()`, `VITE_COLLAB_URL = 'ws://127.0.0.1:1299'`. If `localProject()` throws in the config, rethrow with the Supabase-down message so it surfaces before the web server starts.
- Global setup order: `checkLocalDatabase` → `enableLocalLogin` → create users → `createCollabServer({ databaseUrl: serverDatabaseUrlFor(...), supabaseUrl, port: 1299, debounce: 0, maxDebounce: 0 }).listen()`; return a teardown that calls `destroy()`.

- [ ] **Step 1: Install (approved by the maintainer, 2026-12-09)** `pnpm --filter @coauthor/web add -D -E @playwright/test@1.65.2` and `pnpm --filter @coauthor/web exec playwright install chromium firefox`. Expected: lockfile changes only for Playwright.
- [ ] **Step 2: Write the smoke test** `smoke.e2e.ts`:
  - `a test user signs in through the email form`: `signIn(page, readUsers().ana)`; expect heading `All documents` visible.
  - `the app talks to the e2e collab server`: after sign-in, `createDocument(page, 'Smoke')`, type `hello` into textbox `Smoke`; expect the document status to reach its saved state (the `DocumentStatus` text for synced). This fails if `VITE_COLLAB_URL` from `.env.local` leaked in (Review Focus 2).
- [ ] **Step 3: Run** `pnpm --filter @coauthor/web test:e2e --project chromium` before the config exists — Expected: FAIL (no config / helpers). Then write config, setup, helpers.
- [ ] **Step 4: Run** it again — Expected: 2 passed. Then stop local Supabase (`pnpm supabase stop`), run once more — Expected: fails quickly with `Local Supabase is not running. Run: pnpm supabase start`. Start it again.
- [ ] **Step 5: Run** `pnpm typecheck && pnpm lint` — Expected: clean, with `e2e/` and `playwright.config.ts` covered.
- [ ] **Step 6: Commit** `test(web): Playwright setup with an in-process collab server`.

### Task 3: The skeleton test

**Files:**

- Create: `apps/web/e2e/skeleton.e2e.ts`
- Delete: `apps/web/e2e/smoke.e2e.ts` (its two checks are covered here); update the `chromium` `testMatch`.

**Interfaces:**

- Consumes: `readUsers`, `signIn`, `createDocument`.

- [ ] **Step 1: Write the test** `A shares a document with B and both edit it live`, with `browser.newContext()` twice (`a`, `b`):
  1. `signIn(pageA, ana)`; `createDocument(pageA, 'Walking skeleton')`; type `Line from Ana.` into textbox `Walking skeleton`.
  2. Click `Share`; in dialog `Share "Walking skeleton"` (match the dialog's accessible name as the app gives it), fill `Add people` with `ben.email`; in list `Search results`, click `Add Ben E2E`; expect `People with access` to list `Ben E2E` with `Editor`.
  3. Expect pageA's status to show everything saved (no pending changes) before going on (Review Focus 3).
  4. `signIn(pageB, ben)`; in list `All documents`, expect a row `Walking skeleton` within 45 s; click it.
  5. Expect textbox `Walking skeleton` on pageB to contain `Line from Ana.`.
  6. On pageB, press `End` in the editor, then `Enter`, type `Line from Ben.`; expect pageA's editor to contain `Line from Ben.` (no reload).
  7. On pageA, press `Enter`, type `Second line from Ana.`; expect pageB's editor to contain it.
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test:e2e --project chromium` — Expected: 1 passed. If it fails, debug with the trace (`--trace on`); fix the cause, never add waits on time.
- [ ] **Step 3: Run it 5 times** `pnpm --filter @coauthor/web test:e2e --project chromium --repeat-each 5` — Expected: 5 passed (flake check).
- [ ] **Step 4: Commit** `test(web): the walking skeleton end to end`.

### Task 4: Firefox — choose Share with Space

**Files:**

- Create: `apps/web/e2e/share-space-key.e2e.ts`
- If it fails: modify the cause (`apps/web/src/shell/Menu.tsx`, `apps/web/src/documents/DocumentRowMenu.tsx` or `apps/web/src/sharing/ShareDialog.tsx`) with a test in the matching `*.test.tsx`.

- [ ] **Step 1: Write the test** `choosing Share with Space keeps the dialog open` (Firefox project): `signIn(page, ana)`; `createDocument(page, 'Space key')`; go back to `/`; focus button `More actions for "Space key"`; `keyboard.press(' ')`; expect menuitem `Share` focused (press `ArrowDown` until it is, if Open comes first); `keyboard.press(' ')`; expect dialog visible and textbox `Add people` focused; then `expect(dialog).toBeVisible()` once more after `page.keyboard.up(' ')` has certainly been delivered (assert after a following action such as typing `x` into the field and seeing `x`).
- [ ] **Step 2: Run** `pnpm --filter @coauthor/web test:e2e --project firefox`.
  - **Passes:** go to Step 4.
  - **Fails** (dialog closes or reopens the menu): fix it in this task (maintainer, 2026-12-09). Write a Vitest + RTL test reproducing the keyup sequence (`keyDown` Space on the item, then `keyUp` Space on whatever has focus) in the owning component's test file; watch it fail; fix; watch it pass; rerun the Firefox test.
- [ ] **Step 3: Run** `pnpm --filter @coauthor/web test` — Expected: the unit suite passes.
- [ ] **Step 4: Commit** `test(web): Firefox Space-key check for Share` (plus `fix(web): …` as its own commit if a fix was needed).

### Task 5: The CI job

**Files:**

- Modify: `.github/workflows/ci.yml`

- [ ] **Step 1: Add job `e2e`** (`runs-on: ubuntu-latest`, `timeout-minutes: 30`), parallel to `check`: checkout, pnpm, Node, `pnpm install --frozen-lockfile` (same pinned actions as `check`); `pnpm supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor` (PostgREST stays); `actions/cache` (pinned SHA) on `~/.cache/ms-playwright` keyed `playwright-1.65.2-${{ runner.os }}`; `pnpm --filter @coauthor/web exec playwright install --with-deps chromium firefox`; `pnpm test:e2e`; on `failure()`, `actions/upload-artifact` (pinned SHA) with `apps/web/playwright-report` and `apps/web/test-results`.
- [ ] **Step 2: Validate** locally: `pnpm format:check`, and read the YAML back for indentation. (The job itself first runs on the PR.)
- [ ] **Step 3: Run the definition of done** `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` — Expected: all pass.
- [ ] **Step 4: Commit** `ci: run the end-to-end tests`.
