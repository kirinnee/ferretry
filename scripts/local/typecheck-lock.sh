#!/usr/bin/env bash
# shellcheck disable=SC2034  # TYPECHECK_SLOT is read by the script that sources this file
# Sourced by typecheck.sh: how many typechecks may run at once on this machine, and how one takes a slot.
#
# A whole-workspace `tsc` peaks at 10-11 GB cold (about 3-6 GB with the incremental cache) and uses every core for
# about a minute, and the pre-commit hook runs it on every commit. A machine running many agents in many worktrees
# commits from many of them at once, so some bound is needed to keep the daemon answering. ONE at a time was that
# bound, and it became the queue itself: with twenty worktrees committing, the last waited twenty typechecks
# (40-90 minutes). The bound is now what the box can really carry:
#
#   slots = clamp(min(floor(MemAvailable / 14 GB), floor(cores / 5)), 2, 6)
#
# MemAvailable is read when a run asks for a slot, so it is what is FREE then, not what is built in. One typecheck
# peaks near 12 GB (measured 2026-12-23: six at once, 11.8-12.4 GB each), so 14 GB is one with a little headroom; five
# cores per slot is what six at once cost on a 32-core box (load 80, nobody waiting, each about 233 s instead of 145 s
# alone). The old formula (26 GB, (cores - load) / 8, at most 4) gave ONE slot on every box that was already running a
# preflight, and six callers then waited up to the 600 s cap. A box that cannot be read gets ONE slot (the old
# behaviour), never none: a commit is never refused. `TYPECHECK_SLOTS=n` overrides the count (clamped to 1..6).
#
# A slot is an exclusive flock on `<product>-typecheck.lock` (slot 0, the original name) or `...lock.<n>`, held on
# descriptor 9 for the life of the run. The functions never write into the lock directory (the files are opened in
# append mode) and refuse a lock path that is a symlink or not a regular file before opening it.

# One slot per this much available memory (kB) and per this many cores; never fewer than the minimum, never more than the maximum.
TYPECHECK_KB_PER_SLOT=$((14 * 1024 * 1024))
TYPECHECK_CORES_PER_SLOT=5
TYPECHECK_MIN_SLOTS=2
TYPECHECK_MAX_SLOTS=6

# typecheck_slot_count <meminfo> <cores>: prints the number of slots (2..6; 1 when the box cannot be read).
typecheck_slot_count() {
  local meminfo="$1" cores="$2" override="${TYPECHECK_SLOTS:-}"
  if [[ ${override} =~ ^[0-9]+$ ]]; then
    awk -v n="${override}" -v max="${TYPECHECK_MAX_SLOTS}" 'BEGIN { print (n < 1 ? 1 : (n > max ? max : n)) }'
    return 0
  fi
  local available_kb
  available_kb="$(awk '/^MemAvailable:/ { print $2; exit }' "${meminfo}" 2>/dev/null)" || available_kb=""
  if [[ ! ${available_kb} =~ ^[0-9]+$ ]] || [[ ! ${cores} =~ ^[0-9]+$ ]]; then
    echo 1
    return 0
  fi
  awk -v kb="${available_kb}" -v cores="${cores}" \
    -v per_kb="${TYPECHECK_KB_PER_SLOT}" -v per_core="${TYPECHECK_CORES_PER_SLOT}" \
    -v min="${TYPECHECK_MIN_SLOTS}" -v max="${TYPECHECK_MAX_SLOTS}" '
    BEGIN {
      by_memory = int(kb / per_kb)
      by_cpu = int(cores / per_core)
      n = (by_memory < by_cpu ? by_memory : by_cpu)
      print (n < min ? min : (n > max ? max : n))
    }'
}

# Prints "device:inode" of what "$1" resolves to; fails when it does not exist.
typecheck_file_id() {
  stat -L -c '%d:%i' "$1" 2>/dev/null || stat -L -f '%d:%i' "$1" 2>/dev/null
}

# typecheck_take_slot <lock-dir> <product> <slots> <wait-seconds>
# Takes a free slot on descriptor 9 and sets TYPECHECK_SLOT to its number; waits at most <wait-seconds> for one
# (polling every second, so a slot freed by anyone is taken at once); then runs anyway rather than fail a commit.
# TYPECHECK_SLOT is empty when the run is unlocked (waited out, or a lock path was refused). Always returns 0.
typecheck_take_slot() {
  local dir="$1" product="$2" slots="$3" wait="$4"
  local slot lock fd9_id lock_id
  TYPECHECK_SLOT=""

  # A check started from inside a locked one inherits descriptor 9, an open file description its ancestor already
  # holds the lock on. If descriptor 9 is the same file as one of the slot locks, this run reuses it.
  fd9_id="$(typecheck_file_id /dev/fd/9)" || fd9_id=""
  if [ -n "${fd9_id}" ]; then
    for ((slot = 0; slot < TYPECHECK_MAX_SLOTS; slot++)); do
      lock="$(typecheck_lock_path "${dir}" "${product}" "${slot}")"
      lock_id="$(typecheck_file_id "${lock}")" || lock_id=""
      if [ "${fd9_id}" = "${lock_id}" ]; then
        TYPECHECK_SLOT="${slot}"
        return 0
      fi
    done
  fi

  local begun=${SECONDS} deadline=$((SECONDS + wait)) announced=0
  while :; do
    for ((slot = 0; slot < slots; slot++)); do
      lock="$(typecheck_lock_path "${dir}" "${product}" "${slot}")"
      if [ -L "${lock}" ] || { [ -e "${lock}" ] && [ ! -f "${lock}" ]; } || ! { exec 9>>"${lock}"; } 2>/dev/null; then
        echo "⚠️  cannot open the typecheck lock ${lock}; checking without it" >&2
        return 0
      fi
      if flock -n 9; then
        TYPECHECK_SLOT="${slot}"
        # READY_VERBOSE=1: the READY check separates waiting for the slot from the typecheck's own work (a normal commit prints nothing new).
        if [ "${announced}" = 1 ] && [ "${READY_VERBOSE:-}" = 1 ]; then
          echo "✅ typecheck slot taken after $((SECONDS - begun)) s" >&2
        fi
        return 0
      fi
      exec 9>&-
    done
    if [ "${announced}" = 0 ]; then
      echo "⏳ waiting for another typecheck on this machine (all ${slots} slot(s) busy; up to ${wait} s)" >&2
      announced=1
    fi
    if [ "${SECONDS}" -ge "${deadline}" ]; then
      echo "⚠️  the typecheck lock is still held after ${wait} s; checking anyway" >&2
      return 0
    fi
    sleep 1
  done
}

# The lock file of one slot: slot 0 keeps the original name.
typecheck_lock_path() {
  if [ "$3" = 0 ]; then
    printf '%s/%s-typecheck.lock\n' "$1" "$2"
  else
    printf '%s/%s-typecheck.lock.%s\n' "$1" "$2" "$3"
  fi
}
