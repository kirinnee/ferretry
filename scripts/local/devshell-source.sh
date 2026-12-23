#!/usr/bin/env bash
set -euo pipefail

# The ONE owner of "which files does the devshell depend on", and the small folder the devshell is built from.
#
#   devshell-source.sh --list    the input files, one per line (a tracked file missing from the working tree is listed too)
#   devshell-source.sh --watch   what .envrc must watch: the input files, every directory that holds one, and this script
#   devshell-source.sh           print the path of a folder holding exactly the present input files, creating it when needed
#
# WHY. `use flake` (nix-direnv) runs `nix flake archive` on the whole checkout to put a GC root on it, so every
# fresh worktree copied the entire repository (about 170 MB) into /nix/store, and nothing ever collected the copies:
# 954 on one machine, 3,357 on a test server (584 GB). The devshell derivation itself does not contain the repository
# (one file, `nix/git-hooks/install.sh`, enters the store alone), so it can be built from a folder with only its inputs.
#
# THE INPUTS: flake.nix, flake.lock and every file under nix/ that git tracks OR could track (untracked and not ignored),
# so staging a new file changes nothing about the list, and neither does removing one from the index.
#
# THE FOLDER IS NAMED BY WHAT IS IN IT. The inputs are first COPIED from the working tree (a dirty edit counts, as it
# does for a git flake) into a private folder, and the name is a hash of THOSE copied bytes (raw: no git filters or line
# endings) and their owner-executable bit. So the name always describes the folder it names, even when a file changes
# while this script runs. A changed input names a NEW folder and a new shell; unchanged inputs in another checkout find
# the same folder and add nothing to /nix/store.
#
# NEVER A HALF-WRITTEN, EDITED OR STRAY FOLDER. Everything that looks at, repairs, publishes or removes a folder happens
# under ONE lock shared by every checkout (a holder that died is recognised by its process id and replaced). A finished
# folder is published by one rename, its files are read-only, and before every use it is compared with the copy just taken
# (names, bytes, executable bits, nothing extra) and replaced when it differs in any way.
#
# THE LIST IS CHECKED, NOT TRUSTED. scripts/validate/devshell-inputs.sh evaluates the shell from this folder and from the
# whole repository and fails when the two differ, so a nix file that starts reading anything outside this list is red.
#
# ANYTHING ODD FAILS LOUDLY (exit 1; .envrc then falls back to plain `use flake`): a file name with a space or other
# unusual character, a symlink or any non-file among the inputs, no git, no lock after 30 s, a folder that cannot be written.
#
# KNOWN LIMITS (both as before this script): direnv watches modification times, so a change of ONLY a file's executable
# bit is not seen until `direnv reload`; and when nix cannot evaluate the shell (a flake.nix input with no lock entry) it
# fails and nix-direnv keeps the previous environment with a warning.
#
# Env: FY_DEVSHELL_SRC_DIR     where the folders live (default ${XDG_CACHE_HOME:-~/.cache}/ferretry/devshell-src)
#      FY_DEVSHELL_KEEP        how many newest folders are never removed (default 20)
#      FY_DEVSHELL_KEEP_DAYS   folders used within this many days are never removed (default 7)
#      FY_DEVSHELL_LOCK_WAIT   seconds to wait for the lock (default 30)
#      FY_DEVSHELL_POINTER=0   do not record which folder this checkout uses, and do not clean up (the gate sets it)

fail() {
  echo "devshell-source: $1" >&2
  exit 1
}

root="$(git rev-parse --show-toplevel)" || fail "not inside a git checkout"
cd "${root}"

# --- the input names ---------------------------------------------------------------------------------------------------
list_file="$(mktemp "${TMPDIR:-/tmp}/devshell-list.XXXXXX")"
git ls-files -z --cached --others --exclude-standard -- flake.nix flake.lock nix | LC_ALL=C sort -zu >"${list_file}" || fail "git ls-files failed"
tracked=()
while IFS= read -r -d '' name; do tracked+=("${name}"); done <"${list_file}"
rm -f -- "${list_file}"
[ "${#tracked[@]}" -gt 0 ] || fail "no flake.nix in ${root}"
for name in "${tracked[@]}"; do
  # Plain names only: they are word-split by .envrc, passed to tar and printed one per line.
  [[ ${name} =~ ^[A-Za-z0-9._+/-]+$ ]] && [[ ${name} != -* ]] || fail "unsupported input file name: ${name}"
done

case "${1:-}" in
--list)
  printf '%s\n' "${tracked[@]}"
  exit 0
  ;;
--watch)
  {
    printf '%s\n' "${tracked[@]}" scripts/local/devshell-source.sh nix
    for name in "${tracked[@]}"; do
      dir="$(dirname "${name}")"
      while [ "${dir}" != . ] && [ "${dir}" != / ]; do
        printf '%s\n' "${dir}"
        dir="$(dirname "${dir}")"
      done
    done
  } | LC_ALL=C sort -u
  exit 0
  ;;
esac

present=()
for name in "${tracked[@]}"; do
  if [ -f "${name}" ] || [ -L "${name}" ]; then present+=("${name}"); fi
done
[ "${#present[@]}" -gt 0 ] || fail "none of the input files exists in ${root}"
# A symlink anywhere on the way (an input, or a directory above it) would make tar follow it out of the checkout.
[ -z "$(find "${present[@]}" nix -type l 2>/dev/null | head -n 1)" ] || fail "an input, or a directory holding one, is a symlink"
for name in "${present[@]}"; do [ -f "${name}" ] || fail "an input is not a regular file: ${name}"; done

cache="${FY_DEVSHELL_SRC_DIR:-${XDG_CACHE_HOME:-${HOME}/.cache}/ferretry/devshell-src}"
case "${cache}" in
# A flake URL cannot carry a space, '#' or '?': refuse, and the caller falls back to plain `use flake`.
*[[:space:]\#\?]*) fail "${cache} cannot be written in a flake URL" ;;
esac
mkdir -p "${cache}" || fail "cannot create ${cache}"

# --- remove a whole folder, finished (files read-only) or not -----------------------------------------------------------
rmtree() {
  [ -e "$1" ] || return 0
  chmod -R u+w "$1" 2>/dev/null || true
  rm -rf -- "$1"
}

# --- the lock: a directory holding the owner's process id ---------------------------------------------------------------
lock="${cache}/.lock"
have_lock=0
release() {
  if [ "${have_lock}" = 1 ]; then
    if [ "$(cat "${lock}/pid" 2>/dev/null || true)" = "$$" ]; then rm -rf -- "${lock}"; fi
    have_lock=0
  fi
}
take_lock() {
  local tries=$((${FY_DEVSHELL_LOCK_WAIT:-30} * 10)) waited=0 pid dead
  while :; do
    if mkdir "${lock}" 2>/dev/null; then
      echo "$$" >"${lock}/pid"
      have_lock=1
      return 0
    fi
    pid="$(cat "${lock}/pid" 2>/dev/null || true)"
    dead=0
    if [ -n "${pid}" ]; then
      kill -0 "${pid}" 2>/dev/null || dead=1
    elif [ -n "$(find "${lock}" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then
      dead=1 # no process id after a minute: the holder died between creating the lock and writing it
    fi
    # Whatever holds it, nothing legitimate holds this lock for minutes (a process id can be reused).
    if [ -n "$(find "${lock}" -maxdepth 0 -mmin +5 2>/dev/null)" ]; then dead=1; fi
    # Break a dead one by RENAMING it away: only one breaker wins. If what we got is not the lock we judged dead, someone
    # took the lock in between: give it back. A failed rename falls through to the wait below, so this never spins.
    if [ "${dead}" = 1 ] && mv "${lock}" "${lock}.dead.$$" 2>/dev/null; then
      if [ "$(cat "${lock}.dead.$$/pid" 2>/dev/null || true)" = "${pid}" ] || [ -n "$(find "${lock}.dead.$$" -maxdepth 0 -mmin +5 2>/dev/null)" ]; then
        rm -rf -- "${lock}.dead.$$"
      else
        mv "${lock}.dead.$$" "${lock}" 2>/dev/null || rm -rf -- "${lock}.dead.$$"
      fi
      continue
    fi
    waited=$((waited + 1))
    [ "${waited}" -le "${tries}" ] || return 1
    sleep 0.1
  done
}

# --- copy the inputs once, hash THAT copy ---------------------------------------------------------------------------------
tmp="$(mktemp -d "${cache}/.new.XXXXXX")" || fail "cannot write in ${cache}"
cleanup() {
  release
  rmtree "${tmp}"
}
trap cleanup EXIT
# -p: keep the file modes whatever the umask is.
tar -cf - "${present[@]}" | tar -xpf - -C "${tmp}" || fail "cannot copy the input files"
[ -z "$(find "${tmp}" ! -type f ! -type d | head -n 1)" ] || fail "the copy holds something that is not a plain file"

execs="$(cd "${tmp}" && find "${present[@]}" -maxdepth 0 -perm -u+x | LC_ALL=C sort)"
hashes="$(cd "${tmp}" && printf '%s\n' "${present[@]}" | git hash-object --no-filters --stdin-paths)" || fail "git hash-object failed"
listing="$(
  echo v2
  index=0
  while IFS= read -r hash; do
    file="${present[index]}"
    mode='-'
    if printf '%s\n' "${execs}" | grep -qxF -- "${file}"; then mode='x'; fi
    printf '%s %s %s\n' "${mode}" "${hash}" "${file}"
    index=$((index + 1))
  done <<<"${hashes}"
)"
key="$(printf '%s\n' "${listing}" | git hash-object --stdin)"
dest="${cache}/${key}"

# Is folder $1 the same as folder $2: the same names (and nothing extra), the same bytes, the same executable bits?
same() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 1
  [ "$(cd "$1" && find . | LC_ALL=C sort)" = "$(cd "$2" && find . | LC_ALL=C sort)" ] || return 1
  local file
  for file in "${present[@]}"; do
    [ -f "$1/${file}" ] && [ ! -L "$1/${file}" ] && cmp -s "$2/${file}" "$1/${file}" || return 1
  done
  [ "$(cd "$1" && find . -type f -perm -u+x | LC_ALL=C sort)" = "$(cd "$2" && find . -type f -perm -u+x | LC_ALL=C sort)" ]
}

# --- under the lock: look, repair or publish, touch, note the pointer, clean up -------------------------------------------
take_lock || fail "could not take ${lock} within ${FY_DEVSHELL_LOCK_WAIT:-30} s (another checkout holds it)"
if ! same "${dest}" "${tmp}"; then
  # Absent, half-written by an older script, edited by hand or carrying an extra file: set a wrong one aside by name.
  if [ -e "${dest}" ] || [ -L "${dest}" ]; then mv "${dest}" "${cache}/.bad.${key}.$$"; fi
  find "${tmp}" -type f -exec chmod a-w {} +
  mv "${tmp}" "${dest}"
else
  # A hit: put back the read-only bit a person may have taken off.
  find "${dest}" -type f -exec chmod a-w {} +
fi
[ -d "${dest}" ] || fail "could not publish ${dest}"
touch "${dest}"

if [ "${FY_DEVSHELL_POINTER:-1}" != 0 ]; then
  # Which folder this checkout uses, for the clean-up below (.direnv/ is ignored by git).
  mkdir -p .direnv
  printf '%s\n' "${dest}" >.direnv/devshell-source

  # Old folders go by themselves, best effort and never an error. Kept: the newest FY_DEVSHELL_KEEP, every folder used in
  # the last FY_DEVSHELL_KEEP_DAYS days (so also one that another clone of the repository uses), and every folder a live
  # worktree of THIS repository points to. All of it under the lock a loader holds while it touches and notes its folder,
  # so a folder can never be chosen for removal between a loader accepting it and noting it.
  prune() {
    local keep="${FY_DEVSHELL_KEEP:-20}" days="${FY_DEVSHELL_KEEP_DAYS:-7}"
    local protected="" worktree pointed name count=0
    while IFS= read -r worktree; do
      pointed="$(cat "${worktree}/.direnv/devshell-source" 2>/dev/null || true)"
      if [ -n "${pointed}" ]; then protected="${protected}
${pointed}"; fi
    done < <(git worktree list --porcelain | sed -n 's/^worktree //p')
    # Half-written folders and ones set aside are garbage once they are a day old.
    while IFS= read -r name; do
      if [ -n "${name}" ] && [ "${name}" != "${tmp}" ]; then rmtree "${name}"; fi
    done < <(find "${cache}" -mindepth 1 -maxdepth 1 -type d \( -name '.new.*' -o -name '.bad.*' -o -name '.lock.dead.*' \) -mtime +1 2>/dev/null)
    while IFS= read -r name; do
      # Only folders this script made: a content hash, 40 (sha-1) to 64 (sha-256) lower-case hex digits.
      case "${name}" in '' | *[!0-9a-f]*) continue ;; esac
      [ "${#name}" -ge 40 ] && [ "${#name}" -le 64 ] || continue
      count=$((count + 1))
      [ "${count}" -le "${keep}" ] && continue
      [ -n "$(find "${cache}/${name}" -maxdepth 0 -type d -mtime "+${days}" 2>/dev/null)" ] || continue
      if printf '%s\n' "${protected}" | grep -qxF -- "${cache}/${name}"; then continue; fi
      rmtree "${cache}/${name}"
    done < <(ls -t "${cache}" 2>/dev/null || true)
  }
  prune || true
fi
release

echo "${dest}"
