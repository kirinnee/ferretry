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
#   slots = clamp(min(floor(MemAvailable / 26 GB), floor((cores - load1) / 8)), 1, 4)
#
# 26 GB is two cold typechecks of headroom per slot, and 8 idle cores are what one typecheck uses. A busy or
# unreadable box gets ONE slot (the old behaviour), never none: a commit is never refused. `TYPECHECK_SLOTS=n`
# overrides the count.
#
# A slot is an exclusive flock on `<product>-typecheck.lock` (slot 0, the original name) or `...lock.<n>`, held on
# descriptor 9 for the life of the run. The functions never write into the lock directory (the files are opened in
# append mode) and refuse a lock path that is a symlink or not a regular file before opening it.

# One slot per this much available memory (kB) and per this many idle cores.
TYPECHECK_KB_PER_SLOT=$((26 * 1024 * 1024))
TYPECHECK_CORES_PER_SLOT=8
TYPECHECK_MAX_SLOTS=4

# typecheck_slot_count <meminfo> <loadavg> <cores>: prints the number of slots (1..4).
typecheck_slot_count() {
  local meminfo="$1" loadavg="$2" cores="$3" override="${TYPECHECK_SLOTS:-}"
  if [[ ${override} =~ ^[0-9]+$ ]]; then
    awk -v n="${override}" -v max="${TYPECHECK_MAX_SLOTS}" 'BEGIN { print (n < 1 ? 1 : (n > max ? max : n)) }'
    return 0
  fi
  local available_kb load1
  available_kb="$(awk '/^MemAvailable:/ { print $2; exit }' "${meminfo}" 2>/dev/null)" || available_kb=""
  load1="$(awk '{ print $1; exit }' "${loadavg}" 2>/dev/null)" || load1=""
  if [[ ! ${available_kb} =~ ^[0-9]+$ ]] || [[ ! ${load1} =~ ^[0-9.]+$ ]] || [[ ! ${cores} =~ ^[0-9]+$ ]]; then
    echo 1
    return 0
  fi
  awk -v kb="${available_kb}" -v busy="${load1}" -v cores="${cores}" \
    -v per_kb="${TYPECHECK_KB_PER_SLOT}" -v per_core="${TYPECHECK_CORES_PER_SLOT}" -v max="${TYPECHECK_MAX_SLOTS}" '
    BEGIN {
      by_memory = int(kb / per_kb)
      by_cpu = int((cores - busy) / per_core)
      n = (by_memory < by_cpu ? by_memory : by_cpu)
      print (n < 1 ? 1 : (n > max ? max : n))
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
