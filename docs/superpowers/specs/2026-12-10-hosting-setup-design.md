# Hosting setup (task 3.1): design

Status: approved by the maintainer · 2026-12-10

This is task 3.1 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`, milestone 3, §3.3). It puts the walking skeleton (milestone 2) on Vercel and Render, ready for 3.2 to connect the hosted Supabase project. "The spec" means `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md`.

**(call)** marks a decision the author made, not the maintainer.

## Intent

Milestone 3 is done when the skeleton runs at a public URL and two real people can sign in, create, share and edit together. 3.1 gets the two apps built and running on their hosts and proves the riskiest link early: that the collab server on Render can reach Supabase's Postgres and use `LISTEN` there. 3.2 then sets up the Supabase side and checks the whole path with two people.

## Boundary with 3.2 (maintainer, 2026-12-10)

The slice plan listed "OAuth redirect URLs for Google and GitHub" under 3.1. Google and GitHub redirect to Supabase's own callback (`https://<project-ref>.supabase.co/auth/v1/callback`), not to Vercel; the Vercel URL goes into Supabase's Site URL and redirect allow-list. All of that is Supabase sign-in configuration, which 3.2 owns. So:

- **3.1:** Render, Vercel, the server bundle, environment variables for the two apps, the `LISTEN` check, the free-tier terms, and a guided script for the maintainer's Render and Vercel steps.
- **3.2:** everything on the Supabase side: reset if needed, Google and GitHub providers and their OAuth apps, Site URL and redirect URLs, pushing migrations, the `collab_server` login and its password, switching the server's `DATABASE_URL` to `collab_server`, and the two-person check.

The slice plan's 3.1 and 3.2 rows are updated to match, in this task's branch.

## Goals

1. **Free-tier terms confirmed** for Vercel Hobby, Render free web services and Supabase free, recorded with the date in slice plan §3.3. Anything that contradicts §3.3 is raised with the maintainer before building on it.
2. **The collab server deploys to Render** from a `render.yaml` Blueprint at the repo root: one free web service, built with the existing `vite build` and started with the existing `pnpm start`.
3. **The web app deploys to Vercel**, with an `apps/web/vercel.json` that rewrites every path to `index.html`, so a deep link (for example a document URL) loads instead of returning 404.
4. **A startup check in the server:** on every start, before listening, the server runs a `LISTEN`/`NOTIFY` round trip on its database connection, logs the result, and exits with a clear error if it fails.
5. **A small server database pool,** sized for Supabase's session-mode pooler.
6. **A lighter server bundle:** a `@coauthor/editor/version` subpath export, so `apps/server` no longer bundles ProseMirror to read `CONTENT_SCHEMA_VERSION`.
7. **Environment variables documented** for both apps, for local and hosted use.
8. **A guided script** that walks the maintainer through the Render and Vercel steps only they can do.

**Done when**, deployed from `chore/hosting-setup` before the PR merges: the Render service is live and its log shows the startup check passing against the hosted Supabase project through the session-mode pooler; the Vercel URL serves the sign-in page, and a deep link loads the app; `pnpm typecheck && pnpm lint && pnpm test` pass. Signing in on the hosted app is not expected to work until 3.2.

## Non-goals

- Anything on the Supabase side (see Boundary).
- The real `LISTEN access_changed` handling, re-checks and downgrades (4.3). The startup check uses a channel of its own and keeps no listener.
- Custom domains, an always-on Render instance, preview deployments for pull requests, monitoring.
- Deploying from CI. Render and Vercel deploy from their own Git integrations.
- The desktop app (milestone 6).

## Anti-goals

- **A secret in the repo.** `render.yaml` declares secret variables with `sync: false`; their values are entered in the dashboards only. No `.env` file with real values is committed.
- **Writing to the remote Supabase project.** The check only connects, listens and notifies. No migrations, no `supabase link`, no `db push` (CLAUDE.md).
- **A deploy that looks healthy when it can't reach the database.** The startup check makes a bad `DATABASE_URL` fail the deploy instead of the first user's connection.
- **Weakening production builds.** The dev-only email sign-in stays out of the Vercel build (1.8's test already guards this).

## Constraints

- **No new dependencies.** Everything here uses what is installed. If the builder finds one is needed, stop and ask (CLAUDE.md).
- **Node 24** (`.nvmrc`, `engines`), **pnpm 12.25.1** (`packageManager`). Both hosts must build with these; how each host is told so is left to the builder (see Left to the builder).
- **Supabase's direct connection is IPv6-only**, and Render's outbound traffic is IPv4. The server connects through the **shared pooler in session mode (port 5432)**, which works over IPv4 on every plan and supports `LISTEN`. Transaction mode (6543) does not support `LISTEN` and is not used. A GitHub issue from April 2024 reported `LISTEN` broken through the pooler with no resolution found, which is why the check exists.
- **Render free web services have no shell and no one-off jobs,** spin down after 15 minutes without HTTP requests or incoming WebSocket messages (since February 2026), take about a minute to wake, and may be restarted at any time. Hence a startup check, not a script run on Render.
- **Until 3.2, the server connects as `postgres`** through the pooler (pooler user `postgres.<project-ref>`), since `collab_server` has no login yet. Its password is entered only in Render's dashboard, and 3.2 replaces it with `collab_server`'s. The guided script says so.
- **Hosted data is throwaway until V1 ships** (slice plan §3.3).
- **Render and Vercel deploy from `production`** (maintainer, 2026-12-10). Migrations reach the hosted database only when the maintainer pushes them, so deploying from `main` would put code live ahead of its schema. A release is therefore one deliberate step the maintainer takes: push any new migrations, then advance `production` to the commit to release. Agents never touch `production` (CLAUDE.md).
- **The deploy is verified before the PR merges** (maintainer, 2026-12-10). While 3.1 is under test, Render and Vercel deploy from `chore/hosting-setup`. After the merge, the maintainer switches both to `production` and advances it to the merged commit.
- **If the startup check fails on Render through the pooler, the builder stops and reports** (maintainer, 2026-12-10), leaving 3.1 unfinished. No fallback is built in advance. The options to decide between then: Supabase's paid IPv4 add-on, a different host for the server, or 4.3 without `LISTEN`.

## Approaches

### The `LISTEN` check (maintainer, 2026-12-10: A)

|                | Approach                                                                                                  | Trade-off                                                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (chosen)** | **Startup check in the server.** Every start runs a `LISTEN`/`NOTIFY` round trip and exits on failure.    | Re-checks on every deploy, including after 3.2 switches to `collab_server`; tested like other server code. A few lines that slightly overlap 4.3. |
| B              | **Temporary start command.** A standalone script swapped in as Render's start command, then swapped back. | No server code, but manual, one-off, and must be repeated after 3.2 changes credentials.                                                          |
| C              | **Run the check from the maintainer's machine.**                                                          | Simple, but doesn't test Render's network, which is the risk. Dropped.                                                                            |

### The 3.1 / 3.2 boundary (maintainer, 2026-12-10: A)

|                | Approach                                                            | Trade-off                                                           |
| -------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **A (chosen)** | **3.1 = Render, Vercel, server; 3.2 = all Supabase configuration.** | Each task owns one area; the risky connection is proven first.      |
| B              | As the slice plan wrote it.                                         | 3.1 would set Supabase sign-in config that 3.2's reset could wipe.  |
| C              | Merge 3.1 and 3.2.                                                  | One walkthrough, but a large task against "one component per task". |

### Deploy configuration **(call)**

Configuration lives in the repo (`render.yaml`, `apps/web/vercel.json`), so it is reviewed and versioned; the guided script covers only accounts, secrets and dashboard clicks. The alternative, dashboard-only settings described in the script, leaves no record of how the hosts are configured.

## The design

### Server bundle

- `packages/editor/src/version.ts` holds `CONTENT_SCHEMA_VERSION` and imports nothing. `packages/editor/src/index.ts` re-exports it from there, so web imports are unchanged.
- `packages/editor/package.json` adds `"./version": "./src/version.ts"`.
- `apps/server` imports `CONTENT_SCHEMA_VERSION` from `@coauthor/editor/version` (in `access.ts` and `server.ts`) and from nowhere else in `@coauthor/editor`.
- A test asserts the built server bundle contains no ProseMirror or Tiptap code **(call)**: for example, build and check `dist/main.js` for a marker string, or check the Vite module graph. The builder picks the cheapest reliable form. Record the bundle size before and after in the PR.
- `@coauthor/editor` stays in `apps/server`'s dependencies (it is bundled in, not installed).

### Startup check

- A function in `apps/server` (for example `checkDatabase(sql)`) that, on a dedicated connection: `LISTEN` on a channel used only for this check (for example `collab_startup_check`), `NOTIFY` that channel with a random payload, waits for the payload to arrive with a timeout (about 10 seconds **(call)**), then unlistens.
- `startServer` (`main.ts`) runs it before `listen()`. On success it logs one line, for example `collab server: database reachable, LISTEN ok`. On failure it logs which step failed (connect, listen, notify, timeout) without printing the connection string or password, and the process exits non-zero, so Render marks the deploy failed.
- `createCollabServer` exposes what the check needs (its `sql` pool, or a `checkDatabase()` method) so the check uses the server's own connection settings **(call)**.
- In-process tests (`server.test.ts` / `main.test.ts`, against local Supabase as today) cover: the check passes against local Postgres; an unreachable database fails fast with the step named and no secret in the message. Vitest, as CLAUDE.md requires for server hooks.
- The e2e setup and tests that call `createCollabServer` directly are unaffected unless they call `startServer`.

### Database pool

- `postgres(..., { max: 10 })` in `server.ts` becomes a small number that fits the free tier's session-mode pool, leaving room for the check's dedicated connection and for the future 4.3 listener. The builder reads Supabase's current pool size for the free tier and picks the number; the expected range is 3–5 **(call)**.
- `max` may become configurable through an optional `DATABASE_POOL_MAX` variable **(call)**; the default is the free-tier value.
- The builder confirms that `postgres` (porsager) works through Supavisor session mode with its default prepared statements. If it does not, the fix (`prepare: false`) is part of this task.

### Render

`render.yaml` at the repo root:

- One web service, `plan: free`, `runtime: node`, the region closest to the Supabase project **(call: the guided script asks the maintainer to pick the region matching their Supabase project)**.
- Build: install with the repo's pnpm and build only the server and its workspace dependencies (for example `pnpm install --frozen-lockfile && pnpm --filter @coauthor/server build`).
- Start: `pnpm --filter @coauthor/server start`.
- Health check path: an HTTP path the Hocuspocus server answers with 200 (Hocuspocus answers plain HTTP requests); the builder confirms which.
- Environment: `DATABASE_URL` and `SUPABASE_URL` as `sync: false` (entered in the dashboard); `NODE_VERSION` or equivalent if Render needs it. `PORT` is set by Render and already read.
- `buildFilter` paths: `apps/server/**`, `packages/editor/**`, `packages/shared/**`, `pnpm-lock.yaml`, `package.json`, `pnpm-workspace.yaml`, `render.yaml`, so web-only changes don't redeploy the server **(call)**.
- Auto-deploy on push to the deploy branch. `render.yaml` names `production` **(call)**; while 3.1 is under test the maintainer overrides it to `chore/hosting-setup` in the Blueprint's settings, and the guided script says when to switch it back. If Render can't override a Blueprint's branch, the builder commits `chore/hosting-setup` in `render.yaml` and the post-merge step changes it to `production` in a follow-up PR; the builder confirms which, on Render.

### Vercel

- Project root directory `apps/web`, framework Vite, output `dist`. Install runs at the workspace root with pnpm.
- `apps/web/vercel.json`: a rewrite from every path to `/index.html`. Static assets are served first by Vercel, so the rewrite affects only unknown paths.
- Environment (Production): `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_COLLAB_URL` (`wss://<service>.onrender.com`). These are inlined at build time, so changing one needs a redeploy; the guided script says so.
- Vercel's production branch is `production`; during 3.1's test it is set to `chore/hosting-setup` in the project settings, then switched back.
- Preview deployments are turned off **(call)**, since OAuth redirect URLs in 3.2 cover only the production URL.
- An ignored-build step so server-only changes don't rebuild the web app is optional **(call: leave it out)**.

### Environment variables

- `apps/server/.env.example` and `apps/web/.env.example` each gain a "hosted" comment block: what each variable is on the hosts, where its value comes from (for `DATABASE_URL`, the session-mode pooler string from Supabase's Connect dialog, `postgres.<ref>` until 3.2), and that real values never go in the repo.
- If `configFromEnv` gains `DATABASE_POOL_MAX`, `config.test.ts` covers it.

### Guided script

- A bash wizard **(call)**, runnable in Git Bash on Windows, at `scripts/hosting-setup.sh` **(call)**, generated with the `wizard` skill. It never reads, stores or prints a secret; it tells the maintainer where to paste each one.
- Steps, each with a check the maintainer confirms before moving on:
  1. Confirm the free-tier terms recorded in §3.3 still match what the sign-up pages say.
  2. Find the Supabase project's session-mode pooler connection string and project URL. The `postgres` password is not shown again after a project is created; if it has been lost, reset it in Database settings (allowed, maintainer 2026-12-10: hosted data is throwaway, and 3.2 replaces this login with `collab_server`).
  3. Create a Render account, connect GitHub, create the Blueprint from `render.yaml` deploying `chore/hosting-setup`, pick the region, enter `DATABASE_URL` and `SUPABASE_URL`.
  4. Watch the first deploy; confirm the startup-check line in the log. If it fails, what each failure step means, and that a pooler failure stops the task (Constraints).
  5. Create the Vercel project from the repo with root `apps/web` and production branch `chore/hosting-setup`; turn off preview deployments; enter the three `VITE_` variables, with `VITE_COLLAB_URL` from step 3's service URL.
  6. Open the Vercel URL (sign-in page appears) and a deep link (app loads, not 404).
  7. Record the two public URLs for 3.2 (in the PR description, not the repo **(call)**).
  8. After the PR merges: switch Render and Vercel to `production`, advance `production` to the merged commit, and confirm both redeploy and the startup check passes again.
- The script states at the start that sign-in won't work until 3.2, and at the end how a release works from now on: push migrations, then advance `production`.

## Tests

| Change                               | Test                                                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Startup check                        | Vitest, in-process against local Supabase: passes; unreachable database fails with the step named and no secret. |
| Pool size / config                   | `config.test.ts` if a variable is added.                                                                         |
| `@coauthor/editor/version`           | Existing editor and server tests keep passing; a bundle test shows no ProseMirror in `dist/main.js`.             |
| `render.yaml`, `vercel.json`, wizard | Verified by the maintainer's deploy (done-when above). No automated test.                                        |

`pnpm test:e2e` is not required: no Playwright-covered flow changes. The builder runs it anyway if the server changes touch `createCollabServer`'s behaviour.

## Left to the builder

- How each host is told Node 24 and pnpm 12.25.1 (`.nvmrc`, `NODE_VERSION`, Corepack settings), verified on the real host.
- The exact pool size, health check path, timeout, test form for the bundle check.
- Wording of log lines and the guided script, within the rules above.
