# Faster CI checks: design

**Task:** 5.17 of the [slice plan](2026-12-04-v1-slice-plan-design.md). **Date:** 2026-12-31.

Points marked **(call)** were decided while writing this, not by the maintainer.

## Why

A CI run takes 8 to 11 minutes, and at least two more slices will add tests. The maintainer wants it shorter, and above all to grow slowly (2026-12-31). Quality comes first: shorter runs are a convenience.

## Goals

- A run takes about 5 minutes.
- More tests mean more machines, not longer runs, and adding a machine is a small change.
- CI says so when it is time to add one.

**Not goals, and not allowed:** removing a test, running fewer on a pull request, or changing the app's timing in tests.

## What takes the time

From eight runs, 2026-12-30 and 31:

| Part                                | Time                      | Why                                                                                       |
| ----------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------- |
| Firefox's tests                     | 333 to 410 s              | One machine runs them all, two at a time                                                  |
| Chromium's tests, on two machines   | 123 to 164 and 336 to 366 | Files are kept whole, and the slow ones are late in the order                             |
| WebKit's tests, phone included      | 304 to 356 s              | One machine                                                                               |
| Starting Supabase, in every job     | 40 to 153 s, once 239     | The first image registry refuses ("Data limit exceeded"); each refusal costs 12 s or more |
| `check`: format, types, lint, tests | 273 to 351 s in all       | One after another                                                                         |

Many browser tests wait for the app's 30-second sync. The slowest takes just over 2 minutes.

## Approaches

| Approach                                              | Slowest browser job | Jobs | Trade-off                                                                                                                                              |
| ----------------------------------------------------- | ------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. More machines, split by test (chosen)**          | about 5 min         | 12   | Nothing about the tests changes except what runs beside them                                                                                           |
| B. The same, with a 3-second sync in tests            | about 4.5 min       | 9    | A fault that wrongly waits for the next sync would pass unseen, as would one in the quiet time between syncs. Rejected for under a minute (maintainer) |
| C. Firefox and WebKit only after merging              | about 7 min         | 3    | Faults show up only after merging                                                                                                                      |
| D. Three or four tests at a time on the same machines | about 5 min         | 5    | Busier machines make tests fail by chance, and the two typing-speed tests less reliable                                                                |

The times are calculated from four real runs, not measured on CI.

## Design

**1. Split by test.** Playwright's `fullyParallel` is on, so tests of one file may run at the same time and on different machines. Each browser then splits evenly by number of tests: Chromium over 4 machines, Firefox over 3, WebKit with the phone over 3. Each machine still runs two tests at a time. This applies on a developer's computer too **(call)**, so what fails on CI can be seen there.

**2. One place to add a machine.** The job list in `ci.yml` stays as it is, one entry per machine. Adding one to a browser means one more entry and a new total in that browser's others. `ci-e2e-coverage.sh` already fails if the jobs together miss a test or run one twice, so a mistake here can't drop tests.

**3. Images from GitHub's registry first.** `SUPABASE_INTERNAL_IMAGE_REGISTRY=ghcr.io` in the workflow. It is the registry the tool falls back to today, so the images are the same. The setting is in the installed version, but undocumented as far as I found. If an upgrade drops it, starting only gets slower again.

**4. `check` becomes two jobs.** `static`: format, types and lint, which need no database. `test`: Supabase, `pnpm test` and the coverage script, which needs Supabase to list the browser tests.

**5. A warning when a job gets long.** When a job's tests take over 5 minutes **(call)**, it shows a warning on the run that names the job and says to add a machine, or for `test`, to split it. It never fails the run. A machine can be slow by chance, so act on it when it returns.

**6. Enough time for tests that wait for a sync.** Some tests allow 45 seconds for one sync but only 30 for the whole test, Playwright's default: in `access-changes`, `manage-collaborators`, `skeleton` and `undo`. They pass only while the wait is short. Each gets a limit that fits its waits, as the other files have. No check in them changes.

## Quality

- The coverage script proves that every browser test still runs exactly once.
- A first trial, all browsers split this way on this computer, six at a time: 156 passed and 1 failed, a test of point 6 that ran out of time. None failed because of another.
- Running beside others from the same file is new for these tests. So the whole set must pass 5 times in a row split this way on this computer, and the pull request's own CI run must pass without a retry. A test that fails is a possible bug: its cause is found, not hidden by keeping its file whole.
- The typing-speed tests compare against a baseline from the same run, and already run beside others.

## Limits

- **The floor:** setup, about 1.5 minutes, plus the slowest single test, 2 minutes today. Machines don't help below that.
- Splitting goes by number of tests, not by their length, so machines won't be equally busy.
- 12 jobs start at once instead of 5. The repository is public, so they cost nothing, but two runs at the same time may have to wait for each other.
- `main` has no branch protection: GitHub allows merging before the checks end, as today. The job names change, which matters if protection is added later.

## Changes to other documents

- **Slice plan:** 5.17 done, with the measured times, and how to add a machine.
- **CLAUDE.md:** one line under "Testing": tests in one file may run at the same time, so none may rely on another.
