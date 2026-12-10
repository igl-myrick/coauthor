# Hosting Setup (Task 3.1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the collab server and the web app deployable to Render and Vercel, prove from Render that the server reaches Supabase's Postgres through the session-mode pooler with `LISTEN` working, and give the maintainer a guided script for the dashboard steps.

**Architecture:**

- `packages/editor` gains a `./version` subpath holding `CONTENT_SCHEMA_VERSION` with no imports; `apps/server` reads the version only from there, so its bundle drops ProseMirror.
- `apps/server` gets a startup database check (`LISTEN`/`NOTIFY` round trip) run by `startServer` before listening, and a smaller, configurable pool.
- Host configuration lives in the repo: `render.yaml` at the root, `apps/web/vercel.json`. A bash wizard at `scripts/hosting-setup.sh` covers what only the maintainer can do.

**Tech Stack:** Node 24, pnpm 12.25.1, Vite 8 (server SSR build), `postgres` 3.4.9, `@hocuspocus/server` 4.9.0, Vitest against local Supabase, Render Blueprints, Vercel.

**Spec:** `docs/superpowers/specs/2026-12-10-hosting-setup-design.md` (read it first). Also the slice plan, `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` §3.3 and milestone 3.

## Global Constraints

- **Worktree and branch:** `../coauthor-hosting-setup`, branch `chore/hosting-setup` (created from `main`; the design is there). Never commit to `main`. Never touch `production`: not commit, merge, push or open PRs against it. Advancing it is the maintainer's.
- **No new dependencies,** no version changes. If one seems needed, stop and ask.
- **No remote Supabase writes:** no `supabase link`, `db push`, or migrations. No migration, Dexie, shared-type or content-schema change in this task (`CONTENT_SCHEMA_VERSION` stays `1`).
- **No secrets in the repo.** `render.yaml` secret variables use `sync: false`. No `.env` file with real values is committed. Error messages and log lines never contain a connection string or password.
- **Session-mode pooler (port 5432) only.** Never transaction mode (6543).
- **Deploy branch:** `render.yaml` and the wizard name `production`; during 3.1's verification both hosts deploy from `chore/hosting-setup`.
- **If the startup check fails on Render through the pooler: stop and report** to the maintainer. Build no fallback.
- **Scope:** `packages/editor/src/version.ts`, `packages/editor/src/content-extensions.ts`, `packages/editor/src/index.ts`, `packages/editor/package.json`; `apps/server/src/**`, `apps/server/.env.example`; `apps/web/vercel.json`, `apps/web/.env.example`; `render.yaml`; `scripts/hosting-setup.sh`; the slice plan's §3.3 and its 3.1 and 3.2 rows. Nothing else.
- **Definition of done:** `pnpm typecheck && pnpm lint && pnpm test` in the worktree (local Supabase running), plus the maintainer's deploy check (Task 7).

## Review Focus

1. **A password in `DATABASE_URL` never reaches a log**, even when the check fails at connect or with a Postgres auth error. Task 3 asserts it.
2. **An unreachable or silent database fails the start within seconds, not never.** A wrong host or a firewalled port must not hang Render's deploy. Task 3 asserts a bounded failure.
3. **The check leaves nothing open.** After it succeeds or fails, the listener connection is closed and `stop()` resolves. Task 3 asserts it.
4. **A bad `DATABASE_POOL_MAX` (empty, `0`, `abc`, `1.5`) gives a clear error naming the variable**, or for empty, the default. Task 2 asserts it.
5. **A deep link with a query string (`/documents/<id>?comment=x`) loads the app on Vercel,** and static assets are not rewritten. The wizard checks it by hand (Task 6, step 6); no automated test exists for Vercel routing.

---

### Task 1: Server bundle without ProseMirror

**Files:**

- Create: `packages/editor/src/version.ts`
- Modify: `packages/editor/src/content-extensions.ts:14`, `packages/editor/package.json` (exports), `apps/server/src/access.ts:4`, `apps/server/src/server.ts:3`
- Test: `apps/server/src/bundle.test.ts`

**Interfaces:**

- Produces: `@coauthor/editor/version` exporting `CONTENT_SCHEMA_VERSION: number` (value `1`). `content-extensions.ts` re-exports it from `./version`, so `schema.test.ts` and `index.ts` keep working unchanged.

- [ ] **Step 1: Record the current bundle size.** Run `pnpm --filter @coauthor/server build` and note `dist/main.js`'s size (Vite prints it) for the PR description.

- [ ] **Step 2: Write the failing test** `bundle.test.ts`: `'the server bundle contains no ProseMirror or Tiptap code'`. It builds with Vite's `build()` API from `apps/server/vite.config.ts` (`configFile`, `root` set to the server directory, `build.write: false`, `logLevel: 'silent'`), joins the output chunks' code, and asserts it contains neither `prosemirror` nor `@tiptap` (case-insensitive). A second guard: the output is under 200 kB (npm packages stay external, so the remaining code is small). After Step 4, tighten the limit to just above the measured size and say so in the PR.

- [ ] **Step 3: Run it to verify it fails.** `pnpm --filter @coauthor/server test -- src/bundle.test.ts`. Expected: FAIL on the `prosemirror` assertion.

- [ ] **Step 4: Implement.** Move `CONTENT_SCHEMA_VERSION` (with its doc comment) to `version.ts`; `content-extensions.ts` does `export { CONTENT_SCHEMA_VERSION } from './version'`. Add `"./version": "./src/version.ts"` to `packages/editor/package.json` exports. `access.ts` and `server.ts` import from `@coauthor/editor/version`. No other `apps/server/src` non-test file imports `@coauthor/editor`.

- [ ] **Step 5: Run the test and the editor and server suites.** `pnpm --filter @coauthor/server test -- src/bundle.test.ts`, then `pnpm --filter @coauthor/editor test` and `pnpm --filter @coauthor/server typecheck`. Expected: PASS. Note the new `dist/main.js` size.

- [ ] **Step 6: Commit.** `refactor(server): read the schema version from a light editor subpath`

### Task 2: A small, configurable database pool

**Files:**

- Modify: `apps/server/src/config.ts`, `apps/server/src/server.ts:37`
- Test: `apps/server/src/config.test.ts`

**Interfaces:**

- Produces: `ServerConfig.databasePoolMax?: number`; `configFromEnv` reads `DATABASE_POOL_MAX`; `createCollabServer` uses `config.databasePoolMax ?? DEFAULT_POOL_MAX`. `DEFAULT_POOL_MAX` is exported from `config.ts`.

- [ ] **Step 1: Pick the default.** Read Supabase's current docs for the free tier's shared-pooler pool size (session mode). Set `DEFAULT_POOL_MAX` to fit with room for the check's listener and 4.3's future listener: expected 3–5. Cite the doc and the number in a comment above the constant.

- [ ] **Step 2: Write the failing tests** in `config.test.ts`:
  - The existing `'reads the variables…'` case: unchanged result (no `databasePoolMax` key when unset).
  - `'reads DATABASE_POOL_MAX'`: `'3'` → `3`; `''` → key absent.
  - `it.each(['0', 'abc', '1.5', '-1', '101'])('rejects DATABASE_POOL_MAX %j')` → throws `/DATABASE_POOL_MAX/`.

- [ ] **Step 3: Run them to verify they fail.** `pnpm --filter @coauthor/server test -- src/config.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement** `parsePoolMax(value: string | undefined): number | undefined` in `config.ts` (integer 1–100, empty is unset) and pass it through; `server.ts` uses it in place of `max: 10`.

- [ ] **Step 5: Run the server suite.** `pnpm --filter @coauthor/server test`. Expected: PASS.

- [ ] **Step 6: Commit.** `feat(server): size the database pool for Supabase's session pooler`

### Task 3: Startup database check

**Files:**

- Create: `apps/server/src/database-check.ts`
- Modify: `apps/server/src/server.ts` (add `checkDatabase` to `CollabServer`), `apps/server/src/main.ts` (`startServer`, `main`)
- Test: `apps/server/src/database-check.test.ts`, `apps/server/src/main.test.ts`

**Interfaces:**

- Produces:
  - `type DatabaseCheckStep = 'connect' | 'listen' | 'notify' | 'timeout'`
  - `class DatabaseCheckError extends Error { readonly step: DatabaseCheckStep }`. Its message is `Database check failed at <step>: <cause message>` and never includes the connection string.
  - `checkDatabase(sql: Sql, opts?: { timeoutMs?: number }): Promise<void>` in `database-check.ts`. Default `timeoutMs` 10 000.
  - `CollabServer.checkDatabase(): Promise<void>`, calling it with the server's own pool.
  - `startServer` runs `checkDatabase()` before `listen()`. On failure it destroys the server and rethrows. On success `main` logs exactly `collab server: database reachable, LISTEN ok`.

- [ ] **Step 1: Write the failing tests** in `database-check.test.ts`, against local Supabase (`serverDatabaseUrl` from `./test/local`):
  - `'passes against the local database'`: resolves.
  - `'leaves no listener open'`: after it resolves, `sql.end({ timeout: 1 })` resolves within 2 s.
  - `'fails at connect, quickly, without the password'`: on `postgresql://collab_server:check-secret-pw@127.0.0.1:1/postgres` with `connect_timeout: 5`. It rejects with a `DatabaseCheckError` whose `step` is `'connect'`, within 10 s. Neither `message` nor `String(error.cause)` contains `check-secret-pw`.
  - `'fails at connect on a wrong password, without it'`: `serverDatabaseUrl` with its password replaced by `wrong-secret-pw`. Same assertions.
  - `'times out when the notification never arrives'`: use `timeoutMs: 50`, and make the payload unreachable by stubbing `sql.notify` to resolve without sending (`vi.spyOn`). It rejects with step `'timeout'`, and the listener is still closed afterwards, as in the second case.

- [ ] **Step 2: Run them to verify they fail.** `pnpm --filter @coauthor/server test -- src/database-check.test.ts`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement `checkDatabase`.**
  - **Steps in order:** `` sql`select 1` `` → `'connect'` (this also runs a prepared statement, so the deploy proves those work through the pooler); `sql.listen(channel, onPayload)` → `'listen'`; `sql.notify(channel, payload)` → `'notify'`; then wait for `onPayload` to receive the payload, with `'timeout'` after `timeoutMs`.
  - **Channel:** `collab_startup_check`. **Payload:** `crypto.randomUUID()`.
  - **Cleanup:** always `unlisten` in `finally`, swallowing cleanup errors.
  - **Errors:** wrap each failure in `DatabaseCheckError` with that step. Keep only the cause's `message` and `code`, never the original error object, since `postgres` errors can carry connection options.

- [ ] **Step 4: Run them to verify they pass.** Same command. Expected: PASS.

- [ ] **Step 5: Write the failing `main.test.ts` cases.**
  - `'the start script fails before listening when the database is unreachable'`: `startServer` with `DATABASE_URL` on port 1 rejects with a `DatabaseCheckError`.
  - The existing start test still passes, now through the check.

- [ ] **Step 6: Implement** `CollabServer.checkDatabase()` and the `startServer`/`main` changes. `main`'s existing catch logs the error's message (not the object) and exits 1.

- [ ] **Step 7: Run the server suite.** `pnpm --filter @coauthor/server test`. Expected: PASS.

- [ ] **Step 8: Commit.** `feat(server): check the database and LISTEN on start`

### Task 4: Free-tier terms and the slice plan

**Files:**

- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (§3.3, milestone 3 rows 3.1 and 3.2)

- [ ] **Step 1: Confirm the current terms** from the providers' own pages: Vercel Hobby (non-commercial use, build and bandwidth limits), Render free web services (spin-down rule, wake time, monthly hours, restarts), Supabase free (pause after inactivity, shared pooler over IPv4 in session mode, pool size). **If anything contradicts §3.3, stop and report it before going on.**

- [ ] **Step 2: Record them** in §3.3 as a dated "Confirmed 2026-12-10" list, with links.

- [ ] **Step 3: Update the 3.1 and 3.2 rows** to the boundary in the design's "Boundary with 3.2" section:
  - **3.1** lists Render, Vercel, the bundle, env vars for the two apps, the startup `LISTEN` check, the terms, and the guided script, and links the design.
  - **3.2** gains Google and GitHub OAuth apps, Site URL and redirect URLs, the `collab_server` login and password, and switching the server's `DATABASE_URL` to `collab_server` (pooler user `collab_server.<project-ref>`).
  - Both rows note that deploys come from `production`.

- [ ] **Step 4: Run `pnpm format:check`.** Expected: PASS.

- [ ] **Step 5: Commit.** `docs: confirm free-tier terms; move Supabase sign-in setup to 3.2`

### Task 5: Render and Vercel configuration

**Files:**

- Create: `render.yaml`, `apps/web/vercel.json`
- Modify: `apps/server/.env.example`, `apps/web/.env.example`
- Test: `apps/server/src/main.test.ts` (health check)

**Interfaces:**

- Consumes: `pnpm --filter @coauthor/server build` / `start` (existing), `DATABASE_POOL_MAX` (Task 2).

- [ ] **Step 1: Write the failing test** in `main.test.ts`: `'answers a plain HTTP GET on / with 200'` (Render's health check). Start through `startServer` with `PORT: '0'`, `fetch` `http://127.0.0.1:<port>/`, and assert `status === 200`. If Hocuspocus already answers, the test passes at once. Keep it as the guard on `healthCheckPath`.

- [ ] **Step 2: Run it.** `pnpm --filter @coauthor/server test -- src/main.test.ts`. If it fails, add the smallest `onRequest` answer for `GET /` in `server.ts` and rerun until it passes.

- [ ] **Step 3: Write `render.yaml`:**
  - one service: `type: web`, `name: coauthor-collab`, `runtime: node`, `plan: free`, `branch: production`, `autoDeploy: true`, `healthCheckPath: /`;
  - `buildCommand`: install with the repo's pnpm (via Corepack) using `--frozen-lockfile`, then `pnpm --filter @coauthor/server build`;
  - `startCommand: pnpm --filter @coauthor/server start`;
  - `envVars`: `DATABASE_URL` and `SUPABASE_URL` with `sync: false`, plus whatever pins Node 24 if Render doesn't read `.nvmrc`;
  - `buildFilter.paths`: `apps/server/**`, `packages/editor/**`, `packages/shared/**`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `render.yaml`.

  Check each field name against Render's Blueprint reference, and how Render picks Node and pnpm. Leave `region` out: the wizard has the maintainer pick it at creation. Add a header comment saying secrets are entered in the dashboard only, and that a release means pushing migrations, then advancing `production`.

- [ ] **Step 4: Write `apps/web/vercel.json`:** `{ "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }`. Check in Vercel's docs that rewrites don't apply when a static file matches the path, so assets stay unaffected. Add any setting Vercel needs for pnpm 12.25.1, such as Corepack; if that setting is an environment variable, the wizard covers it in Task 6 instead.

- [ ] **Step 5: Add a "Hosted" comment block to each `.env.example`.** No real values.
  - **Server:** `DATABASE_URL` is the session-mode pooler string from Supabase's Connect dialog (port 5432, user `postgres.<project-ref>` until 3.2 switches it to `collab_server.<project-ref>`). `SUPABASE_URL` is `https://<project-ref>.supabase.co`. `DATABASE_POOL_MAX` is optional. `PORT` is set by Render.
  - **Web:** the three `VITE_` variables, `VITE_COLLAB_URL=wss://<service>.onrender.com`, and a note that they're baked in at build time, so changing one needs a redeploy.

- [ ] **Step 6: Run the definition of done.** `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check`. Expected: PASS.

- [ ] **Step 7: Commit.** `chore: Render Blueprint and Vercel rewrite for the hosted instance`

### Task 6: Guided setup script

**Files:**

- Create: `scripts/hosting-setup.sh`

- [ ] **Step 1: Generate the wizard** with the `mattpocock-skills:wizard` skill, from the eight steps in the design's "Guided script" section, in that order and with each step's check.
  - **Fixed points:** it runs in Git Bash on Windows. It never reads, stores or prints a secret: it says where to paste each one. It opens with "sign-in won't work until 3.2", and closes with "a release is: push migrations, then advance `production`".
  - **What else it covers:**
    - the lost-password reset (step 2);
    - deploying from `chore/hosting-setup` (steps 3 and 5);
    - turning off Vercel preview deployments (step 5);
    - the stop-and-report rule on a pooler failure (step 4), with what each `DatabaseCheckStep` means;
    - the post-merge switch to `production` (step 8);
    - any Node, pnpm or Corepack setting Task 5 found must be set in a dashboard.

- [ ] **Step 2: Check it.** Run `bash -n scripts/hosting-setup.sh` (expected: no output). Then walk through it once, answering "no" or quitting at each step, to confirm it exits cleanly and changes nothing.

- [ ] **Step 3: Commit.** `chore: guided script for the Render and Vercel setup`

### Task 7: Deploy check and pull request

- [ ] **Step 1: Run the definition of done one last time.** `pnpm typecheck && pnpm lint && pnpm test`. Expected: PASS. Push `chore/hosting-setup`.

- [ ] **Step 2: Hand the deploy to the maintainer.** Ask them to run `bash scripts/hosting-setup.sh` through step 7, deploying from `chore/hosting-setup`. Wait for their report:
  - the Render log shows `collab server: database reachable, LISTEN ok`;
  - the Vercel URL shows the sign-in page;
  - a deep link (with a query string) loads the app.

  **If the check fails at any step, stop and report** the step and the logged message. 3.1 is not done.

- [ ] **Step 3: Open the PR to `main`.** Its description includes:
  - what was built and the files changed;
  - the tests added;
  - the bundle size before and after;
  - the two public URLs;
  - "no migration to push";
  - the post-merge step: switch Render and Vercel to `production` and advance it (wizard step 8).
