#!/usr/bin/env bash
set -euo pipefail
# The byte-wise locale, so no name check below depends on a language's letter ranges; and no git variable of a caller (a hook, a
# script of another checkout) may move this script to a different checkout than the one it runs in.
export LC_ALL=C
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

# The ONE owner of "which files does the devshell depend on", and the small folder the devshell is built from.
#   devshell-source.sh --list    the input files, one per line (a tracked file missing from the working tree included)
#   devshell-source.sh --watch   what .envrc must watch: the inputs, the directories holding them, and this script
#   devshell-source.sh           print the path of a folder holding exactly the present inputs, creating it when needed
#
# WHY. nix-direnv's `use flake` runs `nix flake archive` on the whole checkout, so every fresh worktree copied the repository
# (~170 MB) into /nix/store and nothing collected it (954 copies on one machine). The shell derivation does not contain the
# repository, so it is built from a small folder instead. Two folders with the same content give the same store path, so
# the folder lives INSIDE the worktree (.direnv/devshell-src/<hash>, ignored by git, gone with the worktree): nothing shared.
#
# INPUTS: flake.nix, flake.lock and every file under nix/ that git tracks or could track (staging changes nothing).
# THE NAME IS WHAT IS INSIDE: the inputs are copied first and the name is a hash of the COPIED raw bytes and exec bits, so
# a file that changes while this runs cannot make a name lie. An existing folder of that name is compared with the copy
# (names, bytes, exec bits, nothing extra) and used only when identical; otherwise this run uses its own copy untouched.
# ODD INPUTS FAIL LOUDLY (exit 1, and .envrc falls back to plain `use flake`): a name with a space or odd character, a
# symlink among the inputs or above one, a non-file. scripts/validate/devshell-inputs.sh proves the list complete.
# KNOWN LIMIT (as before): direnv watches modification times, so a change of only a file's exec bit needs `direnv reload`.

fail() {
  echo "devshell-source: $1" >&2
  exit 1
}
cd "$(git rev-parse --show-toplevel)" || fail "not inside a git checkout"

# One name per line: git writes a name with a newline or odd character in quotes, which the check below refuses.
listing="$(git ls-files --cached --others --exclude-standard -- flake.nix flake.lock nix)" || fail "git ls-files failed"
names=()
while IFS= read -r name; do [ -z "${name}" ] || names+=("${name}"); done < <(printf '%s\n' "${listing}" | LC_ALL=C sort -u)
[ "${#names[@]}" -gt 0 ] || fail "no flake.nix here (or git failed)"
for name in "${names[@]}"; do [[ ${name} =~ ^[A-Za-z0-9._+/-]+$ && ${name} != -* ]] || fail "unsupported input file name: ${name}"; done

case "${1:-}" in
--list)
  printf '%s\n' "${names[@]}"
  exit 0
  ;;
--watch)
  # Every directory under nix/ too, empty ones included: a new file there changes the directory's modification time.
  {
    printf '%s\n' "${names[@]}" flake.nix flake.lock scripts/local/devshell-source.sh nix
    find nix -type d 2>/dev/null || true
    for name in "${names[@]}"; do while
      name="$(dirname "${name}")"
      [ "${name}" != . ] && [ "${name}" != / ]
    do echo "${name}"; done; done
  } | LC_ALL=C sort -u | while IFS= read -r name; do
    [[ ${name} =~ ^[A-Za-z0-9._+/-]+$ ]] || fail "unsupported directory or file name: ${name}"
    echo "${name}"
  done
  exit 0
  ;;
esac

present=()
for name in "${names[@]}"; do if [ -e "${name}" ] || [ -L "${name}" ]; then present+=("${name}"); fi; done
[ -z "$(find "${present[@]}" nix -type l 2>/dev/null | head -n 1)" ] || fail "an input, or a directory holding one, is a symlink"
for name in "${present[@]}"; do [ -f "${name}" ] || fail "an input is not a regular file: ${name}"; done

base="${PWD}/.direnv/devshell-src"
# A flake URL cannot carry every character (a checkout in "My Projects", /home/josé, a %, [ or ^ in a folder name): only a short list is
# allowed, anything else fails and .envrc falls back to the plain `use flake`.
[[ ${base} =~ ^[A-Za-z0-9._+/@=,:~-]+$ ]] || fail "${base} cannot be written in a flake URL"
mkdir -p "${base}"
tmp="$(mktemp -d "${base}/.new.XXXXXX")"
final=""
trap '[ "${final}" = "${tmp}" ] || rm -rf -- "${tmp}"' EXIT
tar -cf - "${present[@]}" | tar -xpf - -C "${tmp}" || fail "cannot copy the input files"
plain() { [ -z "$(find "$1" ! -type f ! -type d | head -n 1)" ]; }
plain "${tmp}" || fail "the copy holds something that is not a plain file"

hashes="$(cd "${tmp}" && printf '%s\n' "${present[@]}" | git hash-object --no-filters --stdin-paths)" || fail "git hash-object failed"
key="$({
  echo v3
  index=0
  while read -r hash; do
    if [ -x "${tmp}/${present[index]}" ]; then mode=x; else mode=-; fi
    echo "${mode} ${hash} ${present[index]}"
    index=$((index + 1))
  done <<<"${hashes}"
} | git hash-object --stdin)"
dest="${base}/${key}"

same() { [ -d "$1" ] && [ ! -L "$1" ] && plain "$1" && diff -r "$1" "${tmp}" >/dev/null 2>&1 &&
  [ "$(cd "$1" && find . -type f -perm -u+x | LC_ALL=C sort)" = "$(cd "${tmp}" && find . -type f -perm -u+x | LC_ALL=C sort)" ]; }
# Publish by rename(2), which never lands INSIDE an existing folder (a plain `mv` would): `mv -T`, or perl where mv has no -T (macOS).
[ -e "${dest}" ] || mv -T "${tmp}" "${dest}" 2>/dev/null || perl -e 'rename($ARGV[0], $ARGV[1]) or exit 1' "${tmp}" "${dest}" 2>/dev/null || true
if [ ! -d "${tmp}" ]; then
  final="${dest}"
elif same "${dest}"; then
  final="${dest}" # another run's folder of that name, identical to our copy
fi
[ -n "${final}" ] || final="${tmp}" # the name is taken by something else: use this run's own copy
touch -c "${final}"
# Other names in this one folder go once a week old. Residual: a folder untouched for a week that two shells start using in the
# same second can vanish under the second one; its nix error is loud and `direnv reload` makes a new one.
find "${base}" -mindepth 1 -maxdepth 1 -mtime +7 ! -path "${final}" ! -path "${dest}" ! -path "${tmp}" -exec rm -rf -- {} + 2>/dev/null || true
echo "${final}"
