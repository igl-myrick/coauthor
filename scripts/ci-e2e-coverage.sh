#!/usr/bin/env bash
# Checks that CI's e2e jobs together run every browser test exactly once. Without it, a new
# Playwright project with no job of its own would never run, and nothing would say so.
#
# Reads each job's `args:` line from the workflow, and only lists the tests. Local Supabase must
# be running: the Playwright config asks for its address.
set -euo pipefail

WORKFLOW=${WORKFLOW:-.github/workflows/ci.yml}

list() {
  pnpm --filter @coauthor/web exec playwright test --list "$@" | grep -E '^ +\[' | sort
}

mapfile -t jobs < <(sed -nE 's/^ +args: (--project=.*)$/\1/p' "$WORKFLOW")
if [[ ${#jobs[@]} -eq 0 ]]; then
  echo "::error::Found no e2e jobs in $WORKFLOW."
  exit 1
fi

all=$(list)
covered=$(for args in "${jobs[@]}"; do
  read -ra words <<<"$args"
  list "${words[@]}"
done | sort)

if ! difference=$(diff <(echo "$all") <(echo "$covered")); then
  echo "::error::The e2e jobs don't run every browser test exactly once (< never runs, > runs twice)."
  echo "$difference"
  exit 1
fi
echo "The ${#jobs[@]} e2e jobs run all $(wc -l <<<"$all") browser tests once."
