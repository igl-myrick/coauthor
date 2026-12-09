# Skeleton end-to-end test (2.5): design

Task 2.5 of the V1 slice plan (`docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md`, milestone 2). Approved approach: B (maintainer, 2026-12-09).

## Intent

Milestone 2 is done when user A signs in, creates a document, shares it with user B as an editor, and both edit it together in real time in two browsers. This task turns that sentence into one automated test, so a break anywhere along the path (sign-in, metadata sync, sharing, the collab server, live editing) fails a check before it merges, ahead of the first deploy (3.1). It also takes the Firefox check handed on from 2.4 (`docs/superpowers/specs/2026-12-09-share-dialog-design.md`, "Follow-ups for later tasks").

## Goals

- **The skeleton test** (Chromium), with two browser contexts, one per user:
  1. A signs in through the email form.
  2. A creates a document, gives it a title and types a line.
  3. A opens Share in the document header, finds B by their exact email, keeps the role Editor and adds them.
  4. B signs in. The document appears in B's All documents list with A's title, and B opens it.
  5. B sees A's line.
  6. B types a line, and A sees it without reloading. Then A types again, and B sees it.
- **The Firefox check:** a signed-in owner with one document opens the row's "⋯" menu, chooses Share with the Space key, and the share dialog stays open with focus in the search field.
- **If the Firefox check fails, the fix is part of this task** (maintainer, 2026-12-09): fix the row menu or the share dialog on this branch, with a Vitest and React Testing Library test that reproduces the failure first. The e2e test is never shipped skipped or marked as an expected failure.
- **`pnpm test:e2e`** runs both (the root script already exists and goes through Turborepo to `apps/web`).
- **A second CI job**, `e2e`, runs `pnpm test:e2e` on every pull request to `main` and every push to `main`, in parallel with `check`.

## Non-goals

- Offline cases (5.6), two-tab worker takeover (5.1), the desktop app (6.5), account deletion (7.2).
- Cursors and presence (4.1), comments, roles other than Editor, revoking.
- Testing the server's start script or a production build of the web app. The start script is checked when 3.1 sets up Render.
- Adding `test:e2e` to `pnpm test`. The definition of done stays `pnpm typecheck && pnpm lint && pnpm test`, and CLAUDE.md asks for `pnpm test:e2e` when a task changes a covered flow.

## Anti-goals

- **A flaky check.** A red e2e job tells everyone the path is broken, so the test never waits for a fixed time. Every wait is for something visible on screen, with a timeout long enough to cover one metadata sync (the worker pulls every 30 seconds, on focus and on start).
- **Weakening production.** No test-only path enters a production build. The email form stays dev-only (1.8), and its production-build test stays as it is.
- **Touching anything remote.** Everything runs against local Supabase. No secrets in CI, no `supabase link`, no `db push`.

## Constraints

- **Dependency (approved by the maintainer, 2026-12-09):** `@playwright/test` 1.65.2, pinned, in `apps/web` dev dependencies, with the Chromium and Firefox browsers. Nothing else.
- **Email sign-in exists only in dev builds** (`import.meta.env.DEV`), so the web app under test is `vite dev`.
- **Local Supabase must already be running**, as it must for `pnpm test`. The setup fails with "Local Supabase is not running. Run: pnpm supabase start" otherwise, matching the server's message.
- **The server's test kit (`@coauthor/server/testing`) reads its values with Vitest's `inject`**, so Playwright can't import it. What the e2e setup needs from it (local project URL and keys, turning on the local `collab_server` login) comes from the same underlying functions, exported in a form that doesn't depend on Vitest. Nothing is duplicated by copy.
- **No hand-written role logic, no direct metadata writes from tests**, apart from creating auth users through the admin API (as the server tests do). Documents and grants are created through the UI.
- **CI stays secret-free and pinned:** actions by commit SHA, as in the existing workflow.

## Approaches

- **A. Playwright starts both apps as commands** (`vite dev` and the server's `pnpm dev`). It would test the server's real start path, but CI has no env files, the ports clash with a running `pnpm dev`, and reusing running servers would test whatever the developer has running.
- **B. The setup starts the collab server in-process; Playwright starts only `vite dev` (chosen).** No env files, its own ports, the same locally and in CI, and the server saves without debounce, so it's faster. It doesn't test the start script, which 3.1 covers.
- **C. A production build.** Ruled out: it has no email sign-in, and adding one back would break 1.8's guarantee.

## The design

### Stack

- **Collab server:** Playwright's global setup turns on the local `collab_server` login, starts `createCollabServer` on a fixed port reserved for e2e (`127.0.0.1:1299`) with `debounce: 0` and `maxDebounce: 0`, and its teardown destroys it. The port is fixed because the web server's env has to name it before setup runs.
- **Web app:** Playwright's `webServer` runs `vite dev` on a fixed e2e port (`5199`, `--strictPort`) with `reuseExistingServer: false`, so it never tests a developer's running dev server. The env passes `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (from `supabase status`, or the environment when set, as the server's setup does) and `VITE_COLLAB_URL=ws://127.0.0.1:1299`. Values in the process env win over `apps/web/.env.local`, so a developer's own file is irrelevant.
- **Users:** each run creates fresh confirmed users through the admin API, with unique emails and readable display names (for example "Ana E2E" and "Ben E2E"). Each test signs them in through the real form. No cleanup: local data is disposable, and unique emails keep runs independent.

### Files

- `apps/web/playwright.config.ts`: two projects, `chromium` (runs `skeleton.e2e.ts`) and `firefox` (runs `share-space-key.e2e.ts`); `webServer`; global setup and teardown; traces kept on first retry; one retry in CI only, so a single flake shows in the report without failing the job, and two failures in a row fail it.
- `apps/web/e2e/`: the two test files, the global setup, and small helpers (sign in as a user, create a document from the list). The suffix `.e2e.ts` keeps them out of Vitest's include patterns.
- `apps/web/package.json`: `test:e2e` script and the dependency.
- ESLint and TypeScript configs cover `e2e/` and `playwright.config.ts` with the same rules as `src/`.
- `.github/workflows/ci.yml`: the `e2e` job.

### The CI job

Runs in parallel with `check`. Steps:

1. Checkout, pnpm, Node, `pnpm install --frozen-lockfile` (as `check`).
2. Start local Supabase with the services the app needs: Postgres, GoTrue, Kong and PostgREST stay; the rest are skipped as in `check`.
3. Restore the Playwright browser cache keyed by the Playwright version, then `pnpm --filter @coauthor/web exec playwright install --with-deps chromium firefox`.
4. `pnpm test:e2e`.
5. On failure, upload the Playwright report and traces as an artifact.

### Selectors

Tests find things the way a person does: by role and accessible name ("Add people", "Share", "Search results", the row's "More actions for …" button), not by CSS classes. Where the app gives no accessible name, the builder may add one in the app if that also helps a screen reader; otherwise a `data-` attribute that already exists.

## Left to the builder

- Exact helper names and file split inside `apps/web/e2e/`.
- How the shared setup functions are exported from `apps/server` (a new non-Vitest entry point is fine).
- Timeout values, within the anti-goal above.
- Whether the e2e setup also runs the server setup's "database is behind migrations" check (my call: yes, reuse it).
- Extending the shared local-project helper to return the publishable key, and making a "Local Supabase is not running" error surface first even though `playwright.config.ts` reads `supabase status` before global setup runs.
- Passing `CI` through Turborepo's env handling to Playwright.
- Which lines each user types, and the document title.
- The exact cache path and artifact action in CI, pinned by SHA.

## Maintainer actions

None required: no migration, no schema change, and the dependency is approved above. Optional: `main` has no branch protection or rulesets (checked 2026-12-09), so neither `check` nor `e2e` stops a merge when it fails. Making them required is a repository setting only the maintainer can change.
