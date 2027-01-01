#!/usr/bin/env bash
# Checks that every browser test file belongs to a Playwright project, and that CI's e2e jobs
# together run every browser test exactly once. Without it, a new file missing from the config,
# or a new project with no job of its own, would never run, and nothing would say so.
#
# Reads each job's `args:` line from the workflow, and only lists the tests. Local Supabase must
# be running: the Playwright config asks for its address.
set -euo pipefail

WORKFLOW=${WORKFLOW:-.github/workflows/ci.yml}
TESTS=apps/web/e2e

list() {
  pnpm --filter @coauthor/web exec playwright test --list "$@" | grep -E '^ +\[' | sort
}

mapfile -t jobs < <(sed -nE 's/^ +args: (--project=.*)$/\1/p' "$WORKFLOW")
if [[ ${#jobs[@]} -eq 0 ]]; then
  echo "::error::Found no e2e jobs in $WORKFLOW."
  exit 1
fi

all=$(list)

# Each listed test reads "  [project] › file.e2e.ts:line:column › title".
unlisted=$(comm -23 \
  <(cd "$TESTS" && find . -name '*.e2e.ts' | sed 's|^\./||' | sort) \
  <(sed -nE 's/^ +\[[^]]+\] › (.+\.e2e\.ts):[0-9]+:[0-9]+ .*/\1/p' <<<"$all" | tr '\\' / | sort -u))
if [[ -n $unlisted ]]; then
  echo "::error::Some browser test files never run. Add each to the testMatch list of the browsers it should run in, in apps/web/playwright.config.ts."
  echo "$unlisted"
  exit 1
fi

covered=$(for args in "${jobs[@]}"; do
  read -ra words <<<"$args"
  list "${words[@]}"
done | sort)

if ! difference=$(diff <(echo "$all") <(echo "$covered")); then
  echo "::error::The e2e jobs don't run every browser test exactly once (< never runs, > runs twice). Add a new test file to a topic in each browser that runs it, and give a new Playwright project its own entry: both in the e2e job's matrix, in $WORKFLOW. One that runs twice has words of two topics in its name: rename it, or make those words more exact."
  echo "$difference"
  exit 1
fi
echo "The ${#jobs[@]} e2e jobs run all $(wc -l <<<"$all") browser tests once."
