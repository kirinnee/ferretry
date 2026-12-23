#!/usr/bin/env bash
set -euo pipefail

# The ONE owner of "which files does the devshell depend on", and the small folder the devshell is built from.
#
#   devshell-source.sh --list   the input files (tracked, present in this checkout), one per line
#   devshell-source.sh          print the path of a folder holding exactly those files, creating it when needed
#
# WHY. `use flake` (nix-direnv) runs `nix flake archive` on the whole checkout to put a GC root on it, so every
# fresh worktree copied the entire repository (about 170 MB) into /nix/store, and nothing ever collected the copies:
# 954 on one machine, 3,357 on a test server (584 GB). The devshell derivation itself does not contain the repository
# (one file, `nix/git-hooks/install.sh`, enters the store alone), so it can be built from a folder with only its inputs.
#
# THE FOLDER IS NAMED BY WHAT IS IN IT. The name is a hash of the content and executable bit of every input file, taken
# from the WORKING TREE (a dirty edit counts, as it does for a git flake). A changed input therefore names a NEW folder
# and a new shell; an unchanged input in another checkout finds the same folder and adds nothing to /nix/store.
#
# NEVER A HALF-WRITTEN FOLDER. A folder is written beside its final place and renamed into it; an existing folder is
# compared with the working tree file by file before every use and rebuilt when it differs in any way.
#
# THE LIST IS CHECKED, NOT TRUSTED. scripts/validate/devshell-inputs.sh evaluates the shell from this folder and from the
# whole repository and fails when the two differ, so a nix file that starts reading anything outside this list is red.
#
# Env: FY_DEVSHELL_SRC_DIR  where the folders live (default ${XDG_CACHE_HOME:-~/.cache}/ferretry/devshell-src)
#      FY_DEVSHELL_KEEP     how many newest folders are never removed (default 20)
#      FY_DEVSHELL_KEEP_DAYS  folders used within this many days are never removed (default 7)

root="$(git rev-parse --show-toplevel)"
cd "${root}"

inputs() {
  local file
  while IFS= read -r file; do
    [ -f "${file}" ] && printf '%s\n' "${file}"
  done < <(git ls-files -- flake.nix flake.lock nix)
}

if [ "${1:-}" = "--list" ]; then
  inputs
  exit 0
fi

files=()
while IFS= read -r file; do files+=("${file}"); done < <(inputs)
[ "${#files[@]}" -gt 0 ] || {
  echo "devshell-source: no flake.nix tracked in ${root}" >&2
  exit 1
}

# 'v1' rotates every name when this script's layout changes. The hash is over "mode content-hash path" lines.
listing="$(
  hashes="$(printf '%s\n' "${files[@]}" | git hash-object --stdin-paths)"
  index=0
  echo v1
  while IFS= read -r hash; do
    file="${files[index]}"
    mode='-'
    [ -x "${file}" ] && mode='x'
    printf '%s %s %s\n' "${mode}" "${hash}" "${file}"
    index=$((index + 1))
  done <<<"${hashes}"
)"
key="$(printf '%s\n' "${listing}" | git hash-object --stdin)"

cache="${FY_DEVSHELL_SRC_DIR:-${XDG_CACHE_HOME:-${HOME}/.cache}/ferretry/devshell-src}"
dest="${cache}/${key}"
# A flake URL cannot carry a space, '#' or '?': refuse, and the caller falls back to plain `use flake`.
case "${dest}" in
*[[:space:]\#\?]*)
  echo "devshell-source: ${dest} cannot be written in a flake URL" >&2
  exit 1
  ;;
esac

# Does ${dest} hold exactly the input files, byte for byte and mode for mode?
intact() {
  [ -d "${dest}" ] || return 1
  local file
  for file in "${files[@]}"; do
    [ -f "${dest}/${file}" ] && cmp -s "${file}" "${dest}/${file}" || return 1
    if [ -x "${file}" ]; then [ -x "${dest}/${file}" ] || return 1; else [ ! -x "${dest}/${file}" ] || return 1; fi
  done
  # A `.new.*` folder directly inside ${dest} is another checkout's rename that landed on top of ours (see below): not content.
  [ "$(find "${dest}" -path "${dest}/.new.*" -prune -o -type f -print | wc -l | tr -d ' ')" = "${#files[@]}" ]
}

if ! intact; then
  mkdir -p "${cache}"
  tmp="$(mktemp -d "${cache}/.new.XXXXXX")"
  for file in "${files[@]}"; do
    mkdir -p "${tmp}/$(dirname "${file}")"
    cp -p "${file}" "${tmp}/${file}"
  done
  if [ -e "${dest}" ] && ! intact; then
    # Something is there and it is wrong (half-written by an older script, edited by hand): move it aside by name.
    mv "${dest}" "${cache}/.bad.${key}.$$"
  fi
  # Rename into place. Another checkout may have published the same folder in the meantime: then ours is dropped.
  [ -e "${dest}" ] || mv "${tmp}" "${dest}" 2>/dev/null || true
  [ ! -d "${tmp}" ] || rm -rf -- "${tmp:?}"
  # Two renames racing for a missing ${dest}: the first makes it, the second then moves its folder INTO it. Take ours out again.
  [ ! -d "${dest}/${tmp##*/}" ] || rm -rf -- "${dest:?}/${tmp##*/}"
  intact || {
    echo "devshell-source: could not publish ${dest}" >&2
    exit 1
  }
fi
touch "${dest}"

# Which folder this checkout uses, for the clean-up below (the file sits in .direnv/, which git ignores).
mkdir -p .direnv
printf '%s\n' "${dest}" >.direnv/devshell-source

# Old folders go by themselves, best effort and never an error. Kept: the newest FY_DEVSHELL_KEEP, every folder used in
# the last FY_DEVSHELL_KEEP_DAYS days, and every folder a live worktree of this repository points to. Removing one that is
# still in use would be harmless anyway (the shell lives in /nix/store, and the next load writes the same folder again).
prune() {
  local keep="${FY_DEVSHELL_KEEP:-20}" days="${FY_DEVSHELL_KEEP_DAYS:-7}"
  local protected="" worktree pointed name count=0 expired
  while IFS= read -r worktree; do
    pointed="$(cat "${worktree}/.direnv/devshell-source" 2>/dev/null || true)"
    [ -n "${pointed}" ] && protected="${protected}
${pointed}"
  done < <(git worktree list --porcelain | sed -n 's/^worktree //p')
  expired="$(find "${cache}" -mindepth 1 -maxdepth 1 -type d -mtime "+${days}" 2>/dev/null || true)"
  # Half-written folders and ones moved aside are always garbage once they are a day old.
  find "${cache}" -mindepth 1 -maxdepth 1 -type d \( -name '.new.*' -o -name '.bad.*' \) -mtime +1 -exec rm -rf -- {} + 2>/dev/null || true
  while IFS= read -r name; do
    # Only folders this script made: a content hash, 40 (sha-1) to 64 (sha-256) lower-case hex digits.
    case "${name}" in '' | *[!0-9a-f]*) continue ;; esac
    [ "${#name}" -ge 40 ] && [ "${#name}" -le 64 ] || continue
    count=$((count + 1))
    [ "${count}" -le "${keep}" ] && continue
    printf '%s\n' "${expired}" | grep -qxF -- "${cache}/${name}" || continue
    printf '%s\n' "${protected}" | grep -qxF -- "${cache}/${name}" && continue
    rm -rf -- "${cache:?}/${name:?}"
  done < <(ls -t "${cache}" 2>/dev/null || true)
}
prune || true

echo "${dest}"
