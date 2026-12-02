# Monorepo Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the empty folder into a git repository with a working pnpm + Turborepo monorepo, shared TypeScript/ESLint/Prettier/Vitest config, one real package (`packages/shared`), and an initialised local Supabase project, so that every later plan can run `pnpm typecheck && pnpm lint && pnpm test` and `pnpm supabase start`.

**Architecture:** One root workspace that owns all tooling config (TS base config, one flat ESLint config, Prettier, Turborepo pipeline). Packages are "internal packages": they export TypeScript source directly (`"exports": "./src/index.ts"`) with no build step, and each has only `typecheck` and `test` scripts that Turborepo fans out. Supabase CLI is a pinned dev dependency, not a global install.

**Tech Stack:** pnpm (via Corepack), Turborepo, TypeScript, ESLint flat config + typescript-eslint, Prettier, Vitest, Supabase CLI. Node 24.

**Spec:** `CLAUDE.md` (Tech stack, Repository layout, Commands, Workflow rules). The architecture spec `docs/superpowers/specs/2026-12-01-domain-model-and-database-design.md` is _not_ implemented here; later plans implement it on this skeleton.

## Global Constraints

- Package manager is pnpm only. Never run `npm` or `yarn`. pnpm comes from Corepack (`corepack enable pnpm`); the root `package.json` pins it with `packageManager`.
- Install only these packages, all as root dev dependencies, pinned exactly (no `^`/`~`), at the latest stable version at execution time: `typescript`, `turbo`, `vitest`, `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-config-prettier`, `globals`, `prettier`, `supabase`. Anything else needs the maintainer's approval first.
- Node: `24` (in `.nvmrc`, and `"engines": { "node": ">=24" }`).
- TypeScript: `strict: true` and `noUncheckedIndexedAccess: true` in the base config. No `any` without an explanatory comment.
- Line endings: LF everywhere (`.gitattributes` and Prettier `endOfLine: "lf"`). The maintainer works on Windows.
- Package names use the `@coauthor/` scope.
- Only Task 1 commits to `main`, as a one-time bootstrap the maintainer approved. All other work is on branch `chore/monorepo-skeleton` in worktree `../coauthor-monorepo-skeleton`. Never touch `production`.
- Do not create `apps/web`, `apps/desktop`, `apps/server`, `packages/editor`, or `packages/sync` here. Later plans create them using the "Adding a package" recipe in Task 3's Interfaces block.

## Review Focus

1. **A fresh checkout on Windows shows Prettier diffs from CRLF.** Expected: none. Task 2 sets `.gitattributes` and Prettier `endOfLine`, and Task 4's final check runs `pnpm format:check` in the worktree.
2. **ESLint silently lints no TypeScript files**, for example because the flat config's `files` globs miss `.ts`. Expected: a real `any` is reported. Task 3 has a probe step that proves this.
3. **`vitest run` exits non-zero in a package with no test files.** Expected: every package created has at least one test, and nobody papers over it with `--passWithNoTests`. Task 3's recipe states this.
4. **`pnpm supabase start` fails because Docker isn't running, or ports 54321–54324 are taken.** Expected: a clear precondition step, and the failure isn't mistaken for a config bug. Task 4 checks Docker first.
5. **`pnpm` is missing on a new machine.** Expected: `corepack enable pnpm` followed by `pnpm -v` prints the pinned version. Task 2 verifies this.

---

### Task 1: Bootstrap the git repository (maintainer-approved commit to `main`)

**Files:**

- Create: `.gitignore`, `.gitattributes`, `PLY.md` (copied from `node_modules/ply-css/PLY.md`)
- Delete: `package.json`, `package-lock.json`, `node_modules/` (the npm install of `ply-css`; `apps/web`'s plan re-adds `ply-css` with pnpm)

**Interfaces:**

- Produces: a `main` branch with one commit containing `CLAUDE.md`, `PLY.md`, `docs/`, `.gitignore`, `.gitattributes`.

- [ ] **Step 1: Copy `PLY.md` to the repo root before deleting `node_modules`**

Run (PowerShell): `Copy-Item node_modules/ply-css/PLY.md PLY.md`
Expected: `PLY.md` exists at the root, so `CLAUDE.md`'s "PLY.md at the repo root" reference resolves.

- [ ] **Step 2: Remove the npm artifacts**

Run: `Remove-Item -Recurse -Force node_modules, package-lock.json, package.json`
Expected: the root holds only `CLAUDE.md`, `PLY.md`, `docs/`.

- [ ] **Step 3: Write `.gitignore`**

Entries: `node_modules/`, `.turbo/`, `dist/`, `coverage/`, `*.log`, `.env`, `.env.*` (with `!.env.example`), `.DS_Store`, `Thumbs.db`.

- [ ] **Step 4: Write `.gitattributes`**

Content: `* text=auto eol=lf`

- [ ] **Step 5: Initialise and make the bootstrap commit**

Run: `git init -b main`, then `git add -A`, then commit with message `chore: bootstrap repository` (plus the attribution trailer).
Expected: `git log --oneline` shows exactly 1 commit and `git status` is clean.

- [ ] **Step 6: Create the task worktree**

Run: `git worktree add ../coauthor-monorepo-skeleton -b chore/monorepo-skeleton main`
Expected: `git worktree list` shows both paths. **All remaining tasks run inside `../coauthor-monorepo-skeleton`.**

---

### Task 2: Root workspace and tooling config

**Files (all in the worktree root):**

- Create: `package.json`, `pnpm-workspace.yaml`, `.npmrc`, `.nvmrc`, `turbo.json`, `tsconfig.base.json`, `eslint.config.js`, `.prettierrc.json`, `.prettierignore`

**Interfaces:**

- Produces, for every later plan:
  - **Root scripts:**
    - `dev`: `turbo run dev`
    - `typecheck`: `turbo run typecheck`
    - `lint`: `eslint .`
    - `format`: `prettier --write .`
    - `format:check`: `prettier --check .`
    - `test`: `turbo run test`
    - `test:e2e`: `turbo run test:e2e`
  - **Turborepo tasks:**
    - `typecheck`: `dependsOn ["^typecheck"]`, `outputs []`
    - `test`: `dependsOn ["^typecheck"]`, `outputs []`
    - `test:e2e`: `cache false`
    - `dev`: `cache false`, `persistent true`
  - **`tsconfig.base.json` compiler options:**
    - `target "ES2022"`, `lib ["ES2023"]`, `module "ESNext"`, `moduleResolution "Bundler"`
    - `strict true`, `noUncheckedIndexedAccess true`, `noImplicitOverride true`
    - `verbatimModuleSyntax true`, `isolatedModules true`
    - `resolveJsonModule true`, `skipLibCheck true`, `noEmit true`

- [ ] **Step 1: Enable pnpm through Corepack and record its version**

Run: `corepack enable pnpm`, then `pnpm -v`
Expected: a version prints, for example `10.x.y`. Use that exact version in `packageManager`.

- [ ] **Step 2: Write `package.json`**

Fields:

- `"name": "coauthor"`, `"private": true`, `"type": "module"`
- `"packageManager": "pnpm@<version from Step 1>"`
- `"engines": { "node": ">=24" }`
- the scripts listed in Interfaces

- [ ] **Step 3: Write `pnpm-workspace.yaml`, `.npmrc`, `.nvmrc`**

- `pnpm-workspace.yaml`: `packages: ["apps/*", "packages/*"]`
- `.npmrc`: `save-exact=true` and `engine-strict=true`
- `.nvmrc`: `24`

- [ ] **Step 4: Install the approved dev dependencies**

Run: `pnpm add -D -w typescript turbo vitest eslint @eslint/js typescript-eslint eslint-config-prettier globals prettier`
Expected: `package.json` `devDependencies` holds exact versions with no `^`, and `pnpm-lock.yaml` exists.

- [ ] **Step 5: Write `turbo.json` and `tsconfig.base.json`** with the values in Interfaces.

- [ ] **Step 6: Write `eslint.config.js`**

Flat config using `typescript-eslint`'s `config()` helper, in this order:

1. `{ ignores: ["**/node_modules/**", "**/dist/**", "**/.turbo/**", "**/routeTree.gen.ts", "supabase/**"] }`
2. `@eslint/js` `recommended`
3. `typescript-eslint` `recommendedTypeChecked`, scoped to `files: ["**/*.{ts,tsx}"]`, with `languageOptions.parserOptions.projectService: true`
4. `globals.node` for `**/*.{js,ts}` config files
5. `eslint-config-prettier` last

Leave the `@tanstack/*` and `react-hooks` plugins out; the `apps/web` plan adds them, with approval, when React code exists.

- [ ] **Step 7: Write `.prettierrc.json` and `.prettierignore`**

- `.prettierrc.json`: `{ "endOfLine": "lf", "singleQuote": true, "semi": true, "trailingComma": "all", "printWidth": 100 }` **(choice, change freely)**
- `.prettierignore`: `pnpm-lock.yaml`, `node_modules`, `.turbo`, `dist`, `supabase/.temp`

- [ ] **Step 8: Format, then verify the root tooling runs**

Run: `pnpm format`, then `pnpm format:check && pnpm lint && pnpm typecheck`
Expected: all three exit 0. With no packages yet, Turbo reports 0 tasks, which counts as a pass.

- [ ] **Step 9: Commit**

```bash
git add -A
git commit -m "chore: add pnpm workspace, turborepo, typescript, eslint, prettier"
```

---

### Task 3: `packages/shared` shell and toolchain proof

**Files:**

- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/index.ts`, `packages/shared/src/toolchain.test.ts`

**Interfaces:**

- Consumes: the root scripts, Turborepo tasks and `tsconfig.base.json` from Task 2.
- Produces:
  - Package `@coauthor/shared` with `"exports": { ".": "./src/index.ts" }`. Consumers add `"@coauthor/shared": "workspace:*"`.
  - **The "Adding a package" recipe**, which later plans follow verbatim:
    1. `package.json`: `name "@coauthor/<name>"`, `private true`, `type "module"`, `exports { ".": "./src/index.ts" }`, scripts `typecheck: "tsc --noEmit"` and `test: "vitest run"`.
    2. `tsconfig.json`: `{ "extends": "../../tsconfig.base.json", "include": ["src"] }`. Add `"lib": ["ES2023", "DOM"]` only in packages that run in the browser.
    3. Add at least one real test before the first commit; never use `--passWithNoTests`.
    4. Run `pnpm install` at the root.

- [ ] **Step 1: Write the package files** following the recipe above. `src/index.ts` contains only `export {};`. The shared types plan fills it in.

- [ ] **Step 2: Write the toolchain proof test**

```ts
// packages/shared/src/toolchain.test.ts
import { describe, expect, expectTypeOf, it } from 'vitest';

describe('toolchain', () => {
  it('applies noUncheckedIndexedAccess to indexed reads', () => {
    const values: number[] = [1];
    expectTypeOf(values[0]).toEqualTypeOf<number | undefined>();
    expect(values[0]).toBe(1);
  });
});
```

- [ ] **Step 3: Install and run the checks**

Run: `pnpm install`, then `pnpm typecheck && pnpm test`
Expected: both pass, and Turbo shows `@coauthor/shared:typecheck` and `@coauthor/shared:test`. A `typecheck` failure on `toEqualTypeOf` would mean `noUncheckedIndexedAccess` isn't applied.

- [ ] **Step 4: Probe that ESLint actually checks TypeScript**

Temporarily append `export const probe: any = 1;` to `src/index.ts`, then run `pnpm lint`.
Expected: it fails with `@typescript-eslint/no-explicit-any`. Remove the line, run `pnpm lint` again, and expect a pass.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "chore: add @coauthor/shared package with toolchain test"
```

---

### Task 4: Local Supabase project and Commands docs

**Files:**

- Create (generated): `supabase/config.toml`, `supabase/.gitignore`
- Modify: `package.json` (add the `supabase` dev dependency)
- Modify: `CLAUDE.md`, "Commands" section only

**Interfaces:**

- Produces: `pnpm supabase <cmd>` runs the pinned CLI, and `supabase/migrations/` is ready for the database plan. Local ports are the CLI defaults: API 54321, DB 54322, Studio 54323, Inbucket 54324.

- [ ] **Step 1: Install the CLI and initialise the project**

Run: `pnpm add -D -w supabase`, then `pnpm supabase init`
When prompted, decline the VS Code and IntelliJ Deno settings.
Expected: `supabase/config.toml` exists. Set `project_id = "coauthor"` in it.

- [ ] **Step 2: Check Docker is running**

Run: `docker info`
Expected: server info prints. If it errors, stop and ask the maintainer to start Docker Desktop. Don't change any config.

- [ ] **Step 3: Start the local stack, check it, and stop it**

Run: `pnpm supabase start`, then `pnpm supabase status`, then `pnpm supabase stop`
Expected: `status` lists the API URL `http://127.0.0.1:54321` and the DB URL on port `54322`, and `stop` exits 0. Never run `supabase link` or `supabase db push`.

- [ ] **Step 4: Update `CLAUDE.md` "Commands" to match the real scripts**

Replace the code block in "Commands" with the following and delete the "Update these…" HTML comment. Change nothing else in `CLAUDE.md`.

```bash
corepack enable pnpm               # once per machine
pnpm install                       # install (never use npm or yarn)
pnpm dev                           # run all apps via Turborepo
pnpm --filter <package> dev        # run one app/package
pnpm typecheck                     # tsc across the monorepo
pnpm lint                          # ESLint
pnpm format                        # Prettier (write); pnpm format:check to verify
pnpm test                          # Vitest
pnpm test:e2e                      # Playwright (web + Electron)

pnpm supabase start                # local Supabase stack (Docker must be running)
pnpm supabase db reset             # rebuild local DB from migrations
pnpm supabase migration new <name> # create a migration file (notify first)
```

- [ ] **Step 5: Run the full definition of done**

Run: `pnpm format:check && pnpm typecheck && pnpm lint && pnpm test`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "chore: initialise local supabase project and document commands"
```

When finishing, report:

- the exact versions installed, so the maintainer can see what was pinned
- that no migration was written
- that the branch is ready for a pull request into `main`
