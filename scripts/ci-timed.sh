#!/usr/bin/env bash
# Runs a CI job's tests, and shows a warning on the run when they take longer than a limit, so that
# the checks don't get slow unnoticed (faster CI design). It never fails a job by itself: it exits
# as the command does. A machine can be slow by chance, so act on a warning that comes back.
#
# Usage: bash scripts/ci-timed.sh <limit in seconds> <advice> <command> [arguments...]
set -uo pipefail

limit=$1
advice=$2
shift 2

minutes() {
  echo "$(($1 / 60))m $(($1 % 60))s"
}

SECONDS=0
"$@"
status=$?
took=$SECONDS

if ((took > limit)); then
  echo "::warning title=This job is getting long::Its tests took $(minutes "$took"), over the limit of $(minutes "$limit"). $advice"
fi
exit "$status"
