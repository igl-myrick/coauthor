#!/usr/bin/env bash
# Starts local Supabase in CI, trying again when one of its ports is taken. Arguments go to
# `supabase start`. CI only: between attempts it deletes the local stack's data.
#
# The workflow reserves the ports, but a connection the machine opened before that can still have
# one, and Linux keeps it for 60 seconds after the connection closes (run 53199595870). So each
# attempt first waits for the ports to be free, and logs what is on them.
#
# The workflow also names one image registry, and then the tool asks no other. When an image
# can't be had there, this tries again with the tool's own list of registries.
#
# Any other failure, such as a broken migration, ends the job at once.
set -uo pipefail

ATTEMPTS=3
# Longer than those 60 seconds, for a connection that is still open when the wait starts.
PORT_WAIT=90
log=$(mktemp)
trap 'rm -f "$log"' EXIT

# The ports in supabase/config.jsonc, listening or connected, with the process that has them.
show_ports() {
  echo "On ports 54320-54329 $1:"
  sudo ss -tanp '( sport >= :54320 and sport <= :54329 )' || true
}

# Goes on after PORT_WAIT seconds either way: the start then says what is wrong.
wait_for_ports() {
  local waited
  for ((waited = 0; waited < PORT_WAIT; waited++)); do
    if [[ -z $(ss -Htan '( sport >= :54320 and sport <= :54329 )') ]]; then
      if ((waited > 0)); then echo "The Supabase ports were free after $waited seconds."; fi
      return
    fi
    sleep 1
  done
  echo "::warning::A Supabase port was still in use after $PORT_WAIT seconds."
}

for ((attempt = 1; attempt <= ATTEMPTS; attempt++)); do
  show_ports "before attempt $attempt"
  wait_for_ports
  pnpm supabase start "$@" 2>&1 | tee "$log" && exit 0
  if grep -q 'address already in use' "$log"; then
    echo "::warning::A Supabase port was already in use (attempt $attempt of $ATTEMPTS)."
  elif [[ -n ${SUPABASE_INTERNAL_IMAGE_REGISTRY-} ]] && grep -q 'failed to pull docker image' "$log"; then
    echo "::warning::$SUPABASE_INTERNAL_IMAGE_REGISTRY didn't give a Supabase image. Trying the tool's other registries (attempt $attempt of $ATTEMPTS)."
    unset SUPABASE_INTERNAL_IMAGE_REGISTRY
  else
    exit 1
  fi
  show_ports "after attempt $attempt"
  docker ps -a || true
  if ((attempt < ATTEMPTS)); then
    pnpm supabase stop --no-backup || true
    sleep 5
  fi
done
exit 1
