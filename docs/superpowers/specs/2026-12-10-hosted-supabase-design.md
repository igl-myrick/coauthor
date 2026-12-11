# Hosted Supabase (task 3.2)

Status: approved by the maintainer · 2026-12-10

## Intent

Milestone 3 is done when the skeleton runs at a public URL and two real people can complete the milestone 2 path: user A signs in, creates a document, shares it with user B as an editor, and both edit it together in real time. Task 3.1 put the collab server on Render (`https://coauthor-collab.onrender.com`) and the web app on Vercel (`https://coauthor-ten.vercel.app`), both deploying from `production`, with the server reaching the existing Supabase project through the session pooler as `postgres`. Task 3.2 connects the rest: sign-in, the schema, the server's own database login, and the two-person check.

Most of the work is dashboard steps only the maintainer can do. The task writes them as a guided script, adds one server check that makes the riskiest step visible, and verifies the result.

## Goals

1. The hosted project signs access tokens with an asymmetric key (ECC or RSA), so the server can verify them against its public keys (`apps/server/src/token.ts`).
2. Google and GitHub sign-in work on the Vercel URL, for any account (slice plan §3.3: sign-up is open).
3. The hosted database has every migration in `supabase/migrations/`, pushed by the maintainer.
4. The server connects as `collab_server` (pooler user `collab_server.<project-ref>`), not `postgres`.
5. **The server checks the project's signing keys at startup** (maintainer, 2026-12-10, approach B) and refuses to start without them, logging why.
6. A guided script, `scripts/hosted-supabase.sh`, walks the maintainer through every step and the two-person check.
7. Two real people complete the milestone 2 path on the hosted instance.

## Non-goals

- Desktop sign-in (deep links): milestone 6.
- An allowlist for sign-up (§3.3: added only if strangers use up free-tier limits).
- Custom domains, email sign-in, Supabase Storage.
- Automating any of the dashboard steps, or the two-person check (Playwright's end-to-end test needs local Supabase's admin API; the hosted project's secret key never leaves its dashboard).

## Anti-goals

- The agent never runs `supabase link`, `db push`, `db reset --linked` or anything else that writes to the remote project (`CLAUDE.md`). The script prints those commands for the maintainer.
- No secret in the repository, the script's output or a log: not the database password, the `collab_server` password, the OAuth client secrets or the Supabase secret key.
- No transaction-mode pooler (6543): it drops `LISTEN`.
- If a hosted step fails in a way the design didn't plan for (the pooler refuses `collab_server`, `pg_cron` isn't available, the key check fails with keys configured), stop and report; build no workaround (same rule as 3.1, maintainer 2026-12-10).

## Constraints

- **Merge first** (maintainer, 2026-12-10). Render and Vercel deploy only from `production`, so the branch can't run on the hosted instance before merging. The PR merges once local checks pass; the maintainer then runs the script, whose release step (advance `production`) ships the key check, and the Render log confirms the earlier steps. The milestone is recorded as done in a small follow-up PR once the two-person check passes.
- Hosted data is throwaway until V1 ships (§3.3), so resetting the project is allowed if its migration history doesn't match.
- Releases follow §3.3: push migrations, then advance `production`.
- Free tier: pool size 15 per pooler user. Switching the server to `collab_server` gives it its own pool; `DEFAULT_POOL_MAX` (4) stays.

## Approaches

### What 3.2 builds (maintainer picked B)

|       | Approach                                                           | Trade-off                                                                                                                           |
| ----- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| A     | Guided script and checklist only, no product code                  | Smallest. A wrong key setting shows up only as "sign-in works but documents never connect", with nothing in any log.                |
| **B** | **Script and checklist, plus a startup check of the signing keys** | One small server change with tests. A missing or unreachable key list becomes a clear line in Render's log, as `LISTEN` did in 3.1. |

### Where the key check lives (my call)

|       | Approach                                                                                   | Trade-off                                                                                               |
| ----- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| **1** | **Its own function next to the token code, run by `startServer` after the database check** | Keeps the database check about Postgres; one more call in `startServer`.                                |
| 2     | A fifth step of `checkDatabase`                                                            | One check, but its steps (connect, listen, notify, timeout) and error type would mix Postgres and HTTP. |

### Order (maintainer picked merge first)

|                 | Approach                                                                          | Trade-off                                                                     |
| --------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **Merge first** | PR merges on local checks; the script runs after, and its release ships the check | The hosted proof comes after merging; the milestone record is a follow-up PR. |
| Branch first    | Point Render and Vercel back at the branch, as 3.1 did                            | Proof before merging, but two more switches each way on both services.        |

## Design

### Signing key check

`apps/server/src/signing-keys.ts` (my call: its own file, like `database-check.ts`):

- `checkSigningKeys(supabaseUrl, { timeoutMs = 10_000 })` fetches `${supabaseUrl}/auth/v1/.well-known/jwks.json` (the URL `createKeys` uses) with Node's `fetch` and an abort signal, and resolves with the number of usable keys.
- A usable key has `kty` `EC`, `RSA` or `OKP`, and `use` absent or `sig`. `oct` (shared-secret) keys don't count: the JWKS endpoint never serves the legacy secret, and the server can't verify with one.
- It throws `SigningKeyCheckError` (message `Signing key check failed: <reason>`) when the request fails or times out, the status isn't 200, the body isn't JSON with a `keys` array, or no key is usable. Reasons name what went wrong (`no answer within 10 s`, `HTTP 404`, `no signing keys`), never anything secret; the URL is public and may appear.
- `startServer` runs it after `checkDatabase` and before `listen`, destroying the server on failure as it does for the database check. `RunningServer` gains `signingKeys: number`; `main` logs `collab server: signing keys found (<n>)` after the database line.
- The check doesn't use `createKeys`: jose fetches lazily and its errors don't distinguish an empty set from a bad token.
- **What it can't prove:** Supabase lists a standby asymmetric key while the legacy secret still signs. A non-empty list therefore doesn't prove tokens are signed with it; the script has the maintainer confirm the current key in the dashboard. The check catches the common case (never set up) and future breakage (keys revoked, wrong `SUPABASE_URL`).

**Tests** (Vitest):

- `signing-keys.test.ts`, against an in-process HTTP server: counts EC and RSA keys; ignores `oct` and `use: enc`; fails on an empty list, HTTP 500, a non-JSON body, a body without `keys`, an unreachable port, and a server that never answers (within the deadline). Passes against local Supabase (which serves one ES256 key).
- `main.test.ts`: fails before listening when `SUPABASE_URL` serves no keys; the existing start test sees `signingKeys >= 1`.

### Guided script: `scripts/hosted-supabase.sh`

Built from the same wizard library as `scripts/hosting-setup.sh`, unedited above the STAGES marker. It never asks for, stores or prints a secret, and writes no file. It asks only for the project ref (public), from which it derives the Supabase URLs, and uses the two hosted URLs from 3.1 as constants. Stages:

1. **Signing keys.** Project Settings → JWT Keys. The current key must be ECC (P-256) or RSA. If it says Legacy JWT secret: create a standby asymmetric key, rotate it to current. (Rotating signs everyone out, harmless now.) Rotate, don't revoke, the legacy secret: revoking can disable legacy API keys, and nothing here needs it revoked. The script then fetches the public JWKS URL itself and shows how many keys it lists.
2. **GitHub OAuth app.** github.com → Settings → Developer settings → OAuth Apps → New: homepage the Vercel URL, callback `https://<ref>.supabase.co/auth/v1/callback`. Paste client ID and a new secret into Supabase → Authentication → Sign In / Providers → GitHub.
3. **Google OAuth client.** Google Cloud console: a project, the consent screen (External; scopes email, profile, openid), publishing status **In production** so any Google account can sign in (basic scopes need no verification), or else the second person added as a test user. A Web client with the Vercel URL as JavaScript origin and the Supabase callback as redirect URI. Paste into Supabase → Google.
4. **Site URL and redirects.** Authentication → URL Configuration: Site URL `https://coauthor-ten.vercel.app`; Redirect URLs `https://coauthor-ten.vercel.app/sign-in` (the app's `redirectTo`, `SignInPage.tsx`).
5. **Migrations.** The maintainer runs, in the main checkout on an up-to-date `main`: `pnpm supabase login`, `pnpm supabase link --project-ref <ref>`, `pnpm supabase migration list`. If the remote lists versions that aren't local (history from before ADR 0003's squash, or anything else unexpected): reset the project (`pnpm supabase db reset --linked`, allowed by §3.3) instead of pushing on top. Otherwise `pnpm supabase db push`. When the CLI asks for the database password, type it at its hidden prompt (see Secrets). A `pg_cron` error here means stop and report.
6. **`collab_server` login.** The maintainer runs `node apps/server/src/collab-password.ts` in their own terminal. It prints a new password (48 hex digits, so the URL needs no encoding) and `alter role collab_server login password 'SCRAM-SHA-256$…';`, which carries only the password's SCRAM verifier; they run that in the SQL editor. The editor's history and any statement log never hold the password (final review, 2026-12-10).
7. **Server `DATABASE_URL`.** Render → coauthor-collab → Environment: change only the user and password, to `collab_server.<ref>` and the new password; keep the host, port 5432 and `?sslmode=require`. Save without deploying (the release does it).
8. **Release.** `git fetch origin`, check `git log origin/main -3` shows this task's merge, `git push origin origin/main:refs/heads/production`. Render and Vercel deploy.
9. **Render log.** Expect `database reachable, LISTEN ok` and `signing keys found (n)`. On failure, the script explains each case: database `connect` (the user or password from step 6–7; the pooler may refuse a custom role, in which case stop and report), signing keys (steps 1 and the `SUPABASE_URL` on Render).
10. **Two-person check.** Below.

### Secrets

The maintainer asked (2026-12-10) that every secret in these steps stays hidden and that any file one could land in is ignored by git before the steps run.

| Secret                                 | Created in                                        | Lives only in                                                                     | Never                                                                        |
| -------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Database password (`postgres`)         | Supabase                                          | the maintainer's password manager; typed at the CLI's hidden prompt               | passed with `-p` or `SUPABASE_DB_PASSWORD` on a command line (shell history) |
| `collab_server` password               | `collab-password.ts` in the maintainer's terminal | Render's `DATABASE_URL` (Postgres and the SQL editor get only its SCRAM verifier) | in a file, a chat or a commit                                                |
| `DATABASE_URL` (contains the password) | assembled by the maintainer                       | Render → Environment                                                              | in `render.yaml` (`sync: false`), a log or an error message                  |
| GitHub OAuth client secret             | GitHub                                            | Supabase → Providers → GitHub                                                     | downloaded or saved to a file                                                |
| Google OAuth client secret             | Google Cloud                                      | Supabase → Providers → Google                                                     | the downloadable `client_secret_*.json` kept in the repository               |
| Supabase CLI access token              | `supabase login`                                  | the OS credential store or `~/.supabase/` (outside the repository)                | in the repository                                                            |

Not secret, and fine in Vercel, docs and the PR: the project ref, the Supabase URL, the publishable key, the JWKS (public keys), the OAuth client IDs, the two hosted URLs.

How it holds:

- **The script** asks only for the project ref. It never asks for, prints or writes a secret, and says where to paste each one.
- **Git:** the root `.gitignore` already ignores `.env` and `.env.*` (except `.env.example`) at any depth, and `supabase/.gitignore` ignores `.temp/` (where `supabase link` writes the project ref and pooler host) and `.branches/`. This task adds, before the steps run: `client_secret*.json` (Google's download) and `supabase/signing_keys.json` (the CLI's local signing-key file; `config.jsonc` warns never to commit it).
- **Logs:** the server logs only error messages, never the connection string (3.1). The key check's messages may name the JWKS URL, which is public.
- **Claude** never needs a secret: the maintainer types them only into the dashboards and the CLI's prompt, never into the chat.

### Two-person check

Two people, two browsers (or one person and a second account in a private window counts only if the maintainer agrees: the milestone says two real people). Before starting, open the Render URL once and wait for it to wake (up to a minute).

1. B signs in first (so B's profile exists to be found), with either provider.
2. A signs in with the other provider, so both are tested.
3. A creates a document and types a title and a line.
4. A shares it with B as editor (search by B's name or email).
5. B opens it from the list; both type; each sees the other's text within a couple of seconds. (Collaborators' cursors come with task 4.1.)
6. Both reload; the content is still there.
7. B signs out and back in; the document is still listed.

Failures map to steps: no sign-in (stages 2–4), documents never connect or show "can't connect" (stage 1 or 7), B not found in search (B never signed in, or the `search_profiles` migration), content gone after reload (stage 7: the server couldn't store).

### Slice plan updates (this PR)

- The 3.2 row gains the signing-key check and links this design.
- After the two-person check, a follow-up PR marks milestone 3 done and records the date.

## Outcome (2026-12-11)

- **Two-person check: passed.** All seven steps passed on the hosted instance. Step 5 first asked for cursors too, but collaborators' cursors are task 4.1, so step 5 now asks only for the text.
- **Signing key check: live.** Render's log shows `signing keys found`.
- **`collab_server` login: open.** Stage 6 gave the role a login (`rolcanlogin` true, no expiry), but the shared pooler answers `28P01 password authentication failed`, even after a fresh password. Two throwaway roles created for the test, one with a plain-text password and one with a pre-hashed verifier, failed the same way, while `postgres` connects. So stage 6's pre-hashed password isn't the cause, and neither is anything specific to `collab_server`. Supabase documents that the shared pooler can keep rejecting a custom role for a while after its password changes ([troubleshooting](https://supabase.com/docs/guides/troubleshooting/fatal-password-authentication-failed)). The direct connection couldn't be tried: it's IPv6-only on the free plan. Render's `DATABASE_URL` went back to `postgres` (with a reset database password) so restarts keep working. Next: probe again later, then a Supabase support ticket or a design change (maintainer's call). Slice plan §6 tracks it.
- **Stage 5:** the Supabase CLI no longer asks for the database password. `supabase login`'s access token is enough, so the script no longer promises a prompt.
- **Google sign-in:** the Google app stays in Testing, because publishing needs a privacy policy URL (slice plan §3.3).

## Left to the builder

- Exact wording of the script's stages and failure explanations.
- The `SigningKeyCheckError` shape beyond its message, and how `startServer` passes the count back.
- Whether `checkSigningKeys` takes an injectable `fetch` or the tests use a real local HTTP server (prefer the real server).
