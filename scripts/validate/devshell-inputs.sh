#!/usr/bin/env bash
set -euo pipefail

# Fails when the devshell depends on a file that scripts/local/devshell-source.sh does not list.
#
# The devshell is built from a small folder of exactly those files (that is what keeps every new worktree from copying the
# whole repository into /nix/store). That is only safe while the shell really depends on nothing else. This gate proves it
# the direct way: it evaluates the shell derivation from the small folder AND from the whole repository, for the default
# and the ci shell on EVERY system the flake supports, and requires the same derivation path each time. A nix file that
# starts reading something outside the list either fails to evaluate in the small folder (the file is not there) or yields
# a different derivation; both are red here, before a stale shell can exist.
#
# Usage: devshell-inputs.sh [--root <checkout>]    (default root: the repository this script is in)
# Needs `nix` on PATH (the devshell, CI and the test servers have it). Exit 0 same shell, 1 differs or does not evaluate,
# 2 cannot run (no nix, no input list).

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ "${1:-}" = "--root" ]; then root="$(cd "${2:?--root needs a directory}" && pwd)"; fi
cd "${root}"

command -v nix >/dev/null || {
  echo "❌ devshell-inputs: nix is not on PATH" >&2
  exit 2
}
owner=./scripts/local/devshell-source.sh
[ -x "${owner}" ] || {
  echo "❌ devshell-inputs: ${owner} is missing or not executable" >&2
  exit 2
}

tmp="$(mktemp -d)"
trap 'chmod -R u+w "${tmp:?}" 2>/dev/null || true; rm -rf -- "${tmp:?}"' EXIT
# A private cache, and NO pointer: this checkout's live `.direnv/devshell-source` must keep naming the folder it really uses.
folder="$(FY_DEVSHELL_POINTER=0 FY_DEVSHELL_SRC_DIR="${tmp}/cache" "${owner}")"
listed="$("${owner}" --list | paste -sd' ' -)"

systems="$(nix eval --no-write-lock-file --raw ".#devShells" --apply 'shells: builtins.concatStringsSep "\n" (builtins.attrNames shells)')"
[ -n "${systems}" ] || {
  echo "❌ devshell-inputs: the flake lists no devShells to compare" >&2
  exit 2
}
failed=0
checked=0
for system in ${systems}; do
  for shell in default ci; do
    attr="devShells.${system}.${shell}.drvPath"
    checked=$((checked + 1))
    # `path:` is the small folder as nix-direnv sees it; the other side is the real checkout, dirty edits included.
    if ! small="$(nix eval --no-write-lock-file --raw "path:${folder}#${attr}" 2>"${tmp}/small.err")"; then
      echo "❌ the ${shell} devshell (${system}) does not evaluate from the small folder (${listed})" >&2
      echo "   so a nix file reads a file that scripts/local/devshell-source.sh does not list. nix said:" >&2
      sed 's/^/     /' "${tmp}/small.err" >&2
      failed=1
      continue
    fi
    full="$(nix eval --no-write-lock-file --raw ".#${attr}")"
    if [ "${small}" != "${full}" ]; then
      echo "❌ the ${shell} devshell (${system}) is a different derivation from the small folder than from the repository" >&2
      echo "     small folder: ${small}" >&2
      echo "     repository:   ${full}" >&2
      echo "   so it depends on a file outside: ${listed}" >&2
      failed=1
    fi
  done
done
if [ "${failed}" -ne 0 ]; then
  echo "   Fix: list the file in scripts/local/devshell-source.sh (its ONE list), or stop reading it from nix." >&2
  exit 1
fi
echo "✅ the devshell is the same derivation from the small folder as from the repository (${checked} shells: ${systems//$'\n'/, })"
