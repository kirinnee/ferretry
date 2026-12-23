#!/usr/bin/env bash
set -euo pipefail

# The ONE owner of "which files does the devshell depend on", and the small folder the devshell is built from.
#
#   devshell-source.sh --list   every TRACKED input file, one per line (a tracked file missing from the working tree
#                               is listed too, so restoring it re-runs .envrc)
#   devshell-source.sh          print the path of a folder holding exactly the present input files, creating it when needed
#
# WHY. `use flake` (nix-direnv) runs `nix flake archive` on the whole checkout to put a GC root on it, so every
# fresh worktree copied the entire repository (about 170 MB) into /nix/store, and nothing ever collected the copies:
# 954 on one machine, 3,357 on a test server (584 GB). The devshell derivation itself does not contain the repository
# (one file, `nix/git-hooks/install.sh`, enters the store alone), so it can be built from a folder with only its inputs.
#
# THE FOLDER IS NAMED BY WHAT IS IN IT. The inputs are first COPIED from the working tree (a dirty edit counts, as it
# does for a git flake) into a private folder, and the name is a hash of THOSE copied bytes (raw: no git filters or line
# endings) and their owner-executable bit. So the name always describes the folder it names, even when a file changes
# while this script runs. A changed input names a NEW folder and a new shell; unchanged inputs in another checkout find
# the same folder and add nothing to /nix/store.
#
# NEVER A HALF-WRITTEN, EDITED OR STRAY FOLDER. A finished folder is read-only and published by one rename, under a lock
# shared by every checkout, so two checkouts never rename into each other. Before every use the folder is compared with
# the copy just taken (names, bytes, executable bits, nothing extra) and replaced when it differs in any way.
#
# THE LIST IS CHECKED, NOT TRUSTED. scripts/validate/devshell-inputs.sh evaluates the shell from this folder and from the
# whole repository and fails when the two differ, so a nix file that starts reading anything outside this list is red.
#
# ANYTHING ODD FAILS LOUDLY (exit 1; .envrc then falls back to plain `use flake`): a file name with a space or other
# unusual character, a symlink among the inputs, no git, no lock after 30 s, a folder that cannot be written.
#
# KNOWN LIMIT (as before this script): direnv watches modification times, so a change of ONLY a file's executable bit is
# not seen until `direnv reload`.
#
# Env: FY_DEVSHELL_SRC_DIR     where the folders live (default ${XDG_CACHE_HOME:-~/.cache}/ferretry/devshell-src)
#      FY_DEVSHELL_KEEP        how many newest folders are never removed (default 20)
#      FY_DEVSHELL_KEEP_DAYS   folders used within this many days are never removed (default 7)
#      FY_DEVSHELL_POINTER=0   do not record which folder this checkout uses, and do not clean up (the gate sets it)

fail() {
  echo "devshell-source: $1" >&2
  exit 1
}

root="$(git rev-parse --show-toplevel)" || fail "not inside a git checkout"
cd "${root}"

# --- the tracked input names -------------------------------------------------------------------------------------------
list_file="$(mktemp "${TMPDIR:-/tmp}/devshell-list.XXXXXX")"
git ls-files -z -- flake.nix flake.lock nix >"${list_file}" || fail "git ls-files failed"
tracked=()
while IFS= read -r -d '' name; do tracked+=("${name}"); done <"${list_file}"
rm -f -- "${list_file}"
[ "${#tracked[@]}" -gt 0 ] || fail "no flake.nix tracked in ${root}"
for name in "${tracked[@]}"; do
  # Plain names only: they are word-split by .envrc, passed to tar and printed one per line.
  [[ ${name} =~ ^[A-Za-z0-9._+/-]+$ ]] && [[ ${name} != -* ]] || fail "unsupported input file name: ${name}"
done

if [ "${1:-}" = "--list" ]; then
  printf '%s\n' "${tracked[@]}"
  exit 0
fi

present=()
for name in "${tracked[@]}"; do
  [ ! -L "${name}" ] || fail "an input is a symlink: ${name}"
  if [ -f "${name}" ]; then present+=("${name}"); fi
done
[ "${#present[@]}" -gt 0 ] || fail "none of the input files exists in ${root}"

cache="${FY_DEVSHELL_SRC_DIR:-${XDG_CACHE_HOME:-${HOME}/.cache}/ferretry/devshell-src}"
case "${cache}" in
# A flake URL cannot carry a space, '#' or '?': refuse, and the caller falls back to plain `use flake`.
*[[:space:]\#\?]*) fail "${cache} cannot be written in a flake URL" ;;
esac
mkdir -p "${cache}" || fail "cannot create ${cache}"

# --- remove a whole folder, finished (read-only) or not -----------------------------------------------------------------
rmtree() {
  [ -e "$1" ] || return 0
  chmod -R u+w "$1" 2>/dev/null || true
  rm -rf -- "$1"
}

lock="${cache}/.lock"
have_lock=0
release() {
  if [ "${have_lock}" = 1 ]; then
    rmdir "${lock}" 2>/dev/null || true
    have_lock=0
  fi
}
take_lock() { # wait up to 30 s; a lock older than 2 minutes belongs to a dead run and is broken
  local waited=0
  until mkdir "${lock}" 2>/dev/null; do
    waited=$((waited + 1))
    if [ "${waited}" -gt 300 ]; then
      [ -n "$(find "${lock}" -maxdepth 0 -mmin +2 2>/dev/null)" ] || return 1
      rmdir "${lock}" 2>/dev/null || true
      waited=0
    fi
    sleep 0.1
  done
  have_lock=1
}

# --- copy the inputs once, hash THAT copy ---------------------------------------------------------------------------------
tmp="$(mktemp -d "${cache}/.new.XXXXXX")" || fail "cannot write in ${cache}"
cleanup() {
  release
  rmtree "${tmp}"
}
trap cleanup EXIT
tar -cf - "${present[@]}" | tar -xf - -C "${tmp}" || fail "cannot copy the input files"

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

# Touch BEFORE the comparison: a clean-up that decides this folder is old checks its age again right before it deletes.
[ ! -d "${dest}" ] || touch "${dest}" 2>/dev/null || true
if ! same "${dest}" "${tmp}"; then
  take_lock || fail "could not take ${lock} (another checkout holds it)"
  if ! same "${dest}" "${tmp}"; then
    # Absent, half-written by an older script, edited by hand or carrying an extra file: set a wrong one aside by name.
    if [ -e "${dest}" ] || [ -L "${dest}" ]; then mv "${dest}" "${cache}/.bad.${key}.$$"; fi
    chmod -R a-w "${tmp}"
    mv "${tmp}" "${dest}"
  fi
  release
  [ -d "${dest}" ] || fail "could not publish ${dest}"
fi

# --- which folder this checkout uses, for the clean-up below (.direnv/ is ignored by git) --------------------------------
if [ "${FY_DEVSHELL_POINTER:-1}" != 0 ]; then
  mkdir -p .direnv
  printf '%s\n' "${dest}" >.direnv/devshell-source
fi

# Old folders go by themselves, best effort and never an error. Kept: the newest FY_DEVSHELL_KEEP, every folder used in
# the last FY_DEVSHELL_KEEP_DAYS days, and every folder a live worktree of this repository points to. Removing one that
# is still in use would be harmless (the shell lives in /nix/store and the next load writes the same folder again), so
# the clean-up only has to be careful, not perfect: it takes the lock without waiting and re-reads a folder's age right
# before deleting it.
prune() {
  local keep="${FY_DEVSHELL_KEEP:-20}" days="${FY_DEVSHELL_KEEP_DAYS:-7}"
  local protected="" worktree pointed name count=0
  mkdir "${lock}" 2>/dev/null || return 0
  have_lock=1
  while IFS= read -r worktree; do
    pointed="$(cat "${worktree}/.direnv/devshell-source" 2>/dev/null || true)"
    if [ -n "${pointed}" ]; then protected="${protected}
${pointed}"; fi
  done < <(git worktree list --porcelain | sed -n 's/^worktree //p')
  # Half-written folders and ones set aside are garbage once they are a day old.
  while IFS= read -r name; do
    if [ -n "${name}" ] && [ "${name}" != "${tmp}" ]; then rmtree "${name}"; fi
  done < <(find "${cache}" -mindepth 1 -maxdepth 1 -type d \( -name '.new.*' -o -name '.bad.*' \) -mtime +1 2>/dev/null)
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
  release
}
if [ "${FY_DEVSHELL_POINTER:-1}" != 0 ]; then prune || true; fi

echo "${dest}"
