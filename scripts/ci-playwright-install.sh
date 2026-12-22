#!/usr/bin/env bash
# Installs Playwright's browsers and their system packages in CI, trying again when it is slow.
# Arguments go to `playwright install --with-deps`. CI only: it changes the runner's apt mirror.
#
# It takes about 30 seconds, but some runners get packages from GitHub's default mirror at about
# 0.1 MB/s, which took 10 to 17 minutes (runs 51150200544 and 51150982080). So each attempt has
# a time limit, and later ones use Ubuntu's own servers. Packages already downloaded are kept.
set -uo pipefail

ATTEMPTS=3
LIMIT=${LIMIT:-180}

# apt runs as root through sudo, so `timeout` can't stop it: left alone, it would go on
# downloading and hold the lock the next attempt needs.
stop_apt() {
  sudo pkill -x apt-get || true
  for ((i = 0; i < 30; i++)); do
    pgrep -x 'apt-get|dpkg' >/dev/null || break
    sleep 1
  done
  # In case it was stopped while installing.
  sudo dpkg --configure -a || true
}

use_ubuntu_servers() {
  local files
  files=$(grep -rlsF azure.archive.ubuntu.com /etc/apt --include='*.txt' --include='*.list' --include='*.sources')
  [[ -z $files ]] || xargs -d '\n' sudo sed -i 's/azure\.archive\.ubuntu\.com/archive.ubuntu.com/g' <<<"$files"
}

for ((attempt = 1; attempt <= ATTEMPTS; attempt++)); do
  timeout --kill-after=10 "$LIMIT" \
    pnpm --filter @coauthor/web exec playwright install --with-deps "$@" && exit 0

  echo "::warning::Installing Playwright's browsers failed or took over $LIMIT seconds (attempt $attempt of $ATTEMPTS)."
  stop_apt
  use_ubuntu_servers
done
exit 1
