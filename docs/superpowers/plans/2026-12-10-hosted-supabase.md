# Hosted Supabase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A startup check that the Supabase project serves signing keys, and a guided script for the maintainer's hosted Supabase steps and the two-person check (task 3.2).

**Architecture:** `checkSigningKeys` (new `apps/server/src/signing-keys.ts`) fetches the project's JWKS and counts usable keys; `startServer` runs it after `checkDatabase` and before `listen`, so a failure stops the deploy with one log line. `scripts/hosted-supabase.sh` is a wizard built from the same library as `scripts/hosting-setup.sh`.

**Tech Stack:** TypeScript, Node 24 `fetch` and `node:http` (tests), Vitest, bash.

**Spec:** `docs/superpowers/specs/2026-12-10-hosted-supabase-design.md`

## Global Constraints

- No new dependencies (CLAUDE.md).
- The agent never runs `supabase link`, `db push`, `db reset --linked` or anything that writes to the remote project, and never touches `production`. The script prints those commands for the maintainer.
- No secret in the repository, the script's output or a log. The script asks only for the project ref.
- Error and log text never contains a connection string; the JWKS URL is public and may appear.
- Session pooler on port 5432 with `?sslmode=require`; never 6543.
- Unplanned hosted failure (pooler refuses `collab_server`, no `pg_cron`, key check fails with keys configured): stop and report, no workaround.
- Usable key: `kty` in `EC`, `RSA`, `OKP` and `use` absent or `sig`.
- Default timeout 10 000 ms. Error message prefix: `Signing key check failed: `. Success log: `collab server: signing keys found (<n>)`.
- Hosted URLs: `https://coauthor-ten.vercel.app` (web), `https://coauthor-collab.onrender.com` (server). Redirect URL `https://coauthor-ten.vercel.app/sign-in`.
- Definition of done per task: `pnpm typecheck && pnpm lint && pnpm test && pnpm format:check` in the worktree (local Supabase running).

## Review Focus

1. **`SUPABASE_URL` with a trailing slash** (`https://x.supabase.co/`): the check must still hit `/auth/v1/.well-known/jwks.json`, not `//auth/...`, or a correct project fails at startup. Test in Task 1.
2. **A JWKS that answers slowly but within the deadline** must pass; only no answer within `timeoutMs` fails. Covered by the hang test plus the local pass.
3. **A body that's JSON but `keys` isn't an array** (`{"keys": {}}`, `null`) must fail with a reason, not throw a `TypeError` from the server's start. Test in Task 1.
4. **A key check failure after a passing database check** must leave no database connection or listening port behind. Test in Task 2.
5. **Re-running the wizard** after a failed stage must not depend on anything it wrote before (it writes nothing); every stage reads only the project ref asked at the start.

---

### Task 1: `checkSigningKeys`

**Files:**

- Create: `apps/server/src/signing-keys.ts`
- Test: `apps/server/src/signing-keys.test.ts`

**Interfaces:**

- Produces:
  - `checkSigningKeys(supabaseUrl: string, options?: { timeoutMs?: number }): Promise<number>`: resolves with the count of usable keys (≥ 1).
  - `class SigningKeyCheckError extends Error` with `readonly reason: string`; `message` is `Signing key check failed: ${reason}`.

- [ ] **Step 1: Write the failing tests**

A helper starts a `node:http` server on port 0 that answers every request with a given status and body (or never answers), and returns its `http://127.0.0.1:<port>` base URL and a `close()`. Tests, each closing its server in `finally`:

```ts
test('counts EC and RSA signing keys', async () => {
  // body {"keys":[{kty:'EC',use:'sig'},{kty:'RSA'}]}
  expect(await checkSigningKeys(base)).toBe(2);
});
test('ignores shared-secret and encryption keys', async () => {
  // {"keys":[{kty:'oct'},{kty:'EC',use:'enc'},{kty:'OKP',use:'sig'}]}
  expect(await checkSigningKeys(base)).toBe(1);
});
test('requests the JWKS path, also when the URL ends in a slash', async () => {
  // server records req.url; call with `${base}/`
  expect(seenPath).toBe('/auth/v1/.well-known/jwks.json');
});
test.each([
  ['an empty list', 200, '{"keys":[]}', 'no signing keys'],
  ['only unusable keys', 200, '{"keys":[{"kty":"oct"}]}', 'no signing keys'],
  ['HTTP 500', 500, '{}', 'HTTP 500'],
  ['a non-JSON body', 200, '<html>', 'not a JSON key set'],
  ['keys not an array', 200, '{"keys":{}}', 'not a JSON key set'],
  ['a null body', 200, 'null', 'not a JSON key set'],
])('fails on %s', async (_name, status, body, reason) => {
  const error = await checkSigningKeys(base).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SigningKeyCheckError);
  expect((error as SigningKeyCheckError).reason).toBe(reason);
  expect((error as Error).message).toBe(`Signing key check failed: ${reason}`);
});
test('fails when nothing listens', async () => {
  // http://127.0.0.1:1
  expect(reason).toBe('unreachable');
});
test('fails within the deadline when the server never answers', async () => {
  // timeoutMs 100; assert reason 'no answer within 0.1 s' and elapsed < 2000 ms
});
test('passes against local Supabase', async () => {
  expect(await checkSigningKeys(supabaseUrl)).toBeGreaterThanOrEqual(1); // from ./test/local
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `corepack pnpm --filter @coauthor/server exec vitest run src/signing-keys.test.ts`
Expected: FAIL, cannot resolve `./signing-keys`.

- [ ] **Step 3: Implement `checkSigningKeys` and `SigningKeyCheckError` in `apps/server/src/signing-keys.ts`**

Strip trailing slashes from `supabaseUrl`, then `fetch` with `AbortSignal.timeout(timeoutMs)`. Reasons: timeout → `no answer within ${timeoutMs / 1000} s`; any other fetch rejection → `unreachable`; status ≠ 200 → `HTTP ${status}`; body unparseable or `keys` not an array → `not a JSON key set`; zero usable keys → `no signing keys`. A file comment says why it doesn't use jose's `createRemoteJWKSet` (lazy, and can't tell an empty set from a bad token) and what a non-empty list can't prove (spec, "What it can't prove").

- [ ] **Step 4: Run the tests to verify they pass**

Run: `corepack pnpm --filter @coauthor/server exec vitest run src/signing-keys.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/signing-keys.ts apps/server/src/signing-keys.test.ts
git commit -m "feat(server): check the Supabase project serves signing keys"
```

### Task 2: Run the check at startup

**Files:**

- Modify: `apps/server/src/main.ts` (`RunningServer`, `startServer`, `main`)
- Test: `apps/server/src/main.test.ts`

**Interfaces:**

- Consumes: `checkSigningKeys`, `SigningKeyCheckError` (Task 1).
- Produces: `RunningServer` gains `signingKeys: number`.

- [ ] **Step 1: Write the failing tests**

```ts
test('the start script reports the signing keys it found', async () => {
  const server = await startServer({
    DATABASE_URL: serverDatabaseUrl,
    SUPABASE_URL: supabaseUrl,
    PORT: '0',
  });
  try {
    expect(server.signingKeys).toBeGreaterThanOrEqual(1);
  } finally {
    await server.stop();
  }
});
test('the start script fails before listening when the project serves no signing keys', async () => {
  // local HTTP server answering {"keys":[]}; SUPABASE_URL = its base; PORT pinned to a free port found first
  await expect(
    startServer({ DATABASE_URL: serverDatabaseUrl, SUPABASE_URL: base, PORT: String(port) }),
  ).rejects.toBeInstanceOf(SigningKeyCheckError);
  expect(await opens(`ws://127.0.0.1:${port}`)).toBe(false);
  await expect.poll(checkBackends, { timeout: 2000 }).toBe(0);
});
```

(Get the free port by listening a `node:net` server on 0, reading its port, closing it.)

- [ ] **Step 2: Run them to verify they fail**

Run: `corepack pnpm --filter @coauthor/server exec vitest run src/main.test.ts`
Expected: FAIL, `signingKeys` undefined and the start resolves instead of rejecting.

- [ ] **Step 3: Implement in `apps/server/src/main.ts`**

`startServer` reads `configFromEnv(env)` once, creates the server, and inside the existing `try` runs `server.checkDatabase()` then `checkSigningKeys(config.supabaseUrl)`, destroying the server and rethrowing on either failure. `main` logs `collab server: signing keys found (${server.signingKeys})` right after the database line. The top-level catch already prints only the message.

- [ ] **Step 4: Run the server tests to verify they pass**

Run: `corepack pnpm --filter @coauthor/server test`
Expected: PASS, all server tests.

- [ ] **Step 5: Check the built server's log**

Run, from the worktree root, with local Supabase up: `corepack pnpm --filter @coauthor/server build`, then start `node apps/server/dist/main.js` with the local `DATABASE_URL`, `SUPABASE_URL` and `PORT=0` (from `apps/server/.env.local` or `src/test/local.ts`) and stop it after the listen line.
Expected: `database reachable, LISTEN ok`, then `signing keys found (1)`, then the listening line. With `SUPABASE_URL=http://127.0.0.1:1`: `collab server: Signing key check failed: unreachable`, exit 1.

- [ ] **Step 6: Commit**

```bash
git add apps/server/src/main.ts apps/server/src/main.test.ts
git commit -m "feat(server): refuse to start without the project's signing keys"
```

### Task 3: Guided script `scripts/hosted-supabase.sh`

**Files:**

- Create: `scripts/hosted-supabase.sh` (executable)
- Modify: `scripts/hosting-setup.sh` only if its after-merge text points to 3.2 wrongly (check; otherwise leave it)

**Interfaces:**

- Consumes: the log lines from Task 2 (`database reachable, LISTEN ok`, `signing keys found (<n>)`, `Signing key check failed: <reason>`, `Database check failed at <step>:`).

- [ ] **Step 1: Copy the wizard library**

Copy everything above the STAGES marker from `scripts/hosting-setup.sh` unchanged. Below it, constants `VERCEL_URL`, `RENDER_URL` (Global Constraints) and `RELEASE_BRANCH=production`.

- [ ] **Step 2: Write the stages**

`TOTAL_STAGES=10`, one `stage` per item of the spec's "Guided script" list, with the spec's dashboard paths and values. Specifics the spec pins:

- Opening: `ask PROJECT_REF` (public; validate 20 lowercase letters, re-ask otherwise), derive `SUPABASE_URL=https://$PROJECT_REF.supabase.co` and the callback `$SUPABASE_URL/auth/v1/callback`. Say once that every secret is typed only into a dashboard or the CLI's hidden prompt, never the terminal's command line or a chat.
- Stage 1: after the dashboard check, `curl -fsS --max-time 10 "$SUPABASE_URL/auth/v1/.well-known/jwks.json"` and show the count of keys (count `"kty"` occurrences); zero or failure means stop. Rotate, don't revoke.
- Stage 3: Google publishing status "In production", or add the second person as a test user. Don't download the client JSON; if downloaded, it's ignored by git (`client_secret*.json`) but delete it.
- Stage 5: commands for the maintainer in the main checkout on an updated `main`; the reset branch for unexpected remote versions; type the database password at the CLI's prompt, never `-p`/`SUPABASE_DB_PASSWORD`. `pg_cron` error → `warn` stop-and-report, exit 1.
- Stage 6: `openssl rand -hex 24` in their own terminal; the `alter role` statement; delete the SQL snippet afterwards.
- Stage 7: change user to `collab_server.$PROJECT_REF` and the password only; keep host, `5432`, `?sslmode=require`; Save without deploying.
- Stage 8: the three release commands, as in `hosting-setup.sh --after-merge`.
- Stage 9: `confirm` both log lines; on no, an `explain_failure` function mapping each logged line to stages (spec stage 9), with stop-and-report for a pooler refusal of `collab_server`.
- Stage 10: the spec's two-person checklist and failure map, then `confirm "Did both people complete every step?"`; yes → "tell Claude, so it can record milestone 3 as done".
- `finish` and `run_wizard "$@"; exit` as in the 3.1 script; usage error on any argument.

- [ ] **Step 3: Check the script**

Run: `bash -n scripts/hosted-supabase.sh && bash scripts/hosted-supabase.sh --bad; echo "exit $?"`
Expected: no syntax error; usage line and `exit 2`. Then `printf 'abc\n' | bash scripts/hosted-supabase.sh` exits without opening anything past the ref prompt (EOF). Grep the file for `password=`, `sb_secret`, `-p ` to confirm no secret is requested or echoed.

- [ ] **Step 4: Commit**

```bash
git add scripts/hosted-supabase.sh
git commit -m "chore: guided script for the hosted Supabase setup and the two-person check"
```

### Task 4: Docs and release prep

**Files:**

- Modify: `docs/superpowers/specs/2026-12-10-hosted-supabase-design.md` (status line)
- Modify: `docs/superpowers/specs/2026-12-04-v1-slice-plan-design.md` (3.2 row)
- Modify: `apps/server/.env.example` (one comment line)

- [ ] **Step 1: Update the docs**

Design status → `approved by the maintainer · 2026-12-10`. The 3.2 row: link the design, add "a startup check of the project's signing keys (maintainer, 2026-12-10)" and "guided script `scripts/hosted-supabase.sh`". `.env.example`: next to `SUPABASE_URL`, note the server checks its JWKS at startup.

- [ ] **Step 2: Full definition of done**

Run: `corepack pnpm typecheck && corepack pnpm lint && corepack pnpm test && corepack pnpm format:check`
Expected: all pass.

- [ ] **Step 3: Commit, push, open the PR**

Commit the docs, push `chore/hosted-supabase`, open the PR to `main`. Description: what was built, files, tests, "no migration to push", and that after merging the maintainer runs `bash scripts/hosted-supabase.sh` (its stage 8 is the release). End with the Claude Code line.
