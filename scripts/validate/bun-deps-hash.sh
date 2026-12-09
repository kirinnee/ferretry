#!/usr/bin/env bash
set -euo pipefail

# A change to what `bun install` reads, committed without recording its dependency hash, used to be
# found only ten minutes into Quick Checks' Nix build (`hash mismatch in fixed-output derivation`).
# This gate finds it in seconds, at pre-commit and at the start of CI, and `--refresh` fixes it.
#
# One owner. nix/bun-deps.hashes.d/ holds ONE FILE PER LOCKFILE STATE: the file is named by the install
# digest and contains just the output hash, and nix/ferretry.nix reads the file for the current digest (no
# file: the build fails with a `got:` hash). Two lockfile PRs add different paths, so GitHub never sees a
# conflict (it ignores .gitattributes merge drivers, so a shared file would conflict however it is marked);
# the price is that after one of them merges the other has no file for the MERGED lockfile, which is what
# this gate reports and `--refresh` repairs.
# this gate reports and `--refresh` repairs.
#
# One list of inputs. The digest is nix/ferretry.nix's own `installDigest` (the one that names the
# dependency derivation): the lockfile, the root and workspace manifests without `version`, the
# vendored override files, the Bun version and the install command. This script evaluates that value
# and recomputes nothing, so the input list has exactly one owner and cannot drift from the build.
#
# Usage: bun-deps-hash.sh [--refresh] [--root <checkout>]    (default root: the repository this script is in)
#   --refresh  record the hash for the current digest: build the dependencies, take the `got:` hash,
#              write nix/bun-deps.hashes.d/<digest> and delete all but the newest 50 files (by the commit
#              that last touched each; an uncommitted file is the newest). Stages the changes (a flake
#              reads only what git knows) but never commits or pushes.
#
# FY_BUN_DEPS_BUILD (test seam) replaces the build command `--refresh` runs; its output must carry `got: <hash>`.

keep=50
directory="nix/bun-deps.hashes.d"
refresh=0
root_dir=""
while [[ $# -gt 0 ]]; do
  case "$1" in
  --refresh)
    refresh=1
    shift
    ;;
  --root)
    root_dir="${2:?--root needs a directory}"
    shift 2
    ;;
  *)
    echo "usage: $0 [--refresh] [--root <checkout>]" >&2
    exit 2
    ;;
  esac
done
[[ -n ${root_dir} ]] || root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

# The digest does not depend on the system: only the Bun version and the install command feed it, and
# both are the same everywhere. Evaluating one fixed system keeps the check identical on every builder.
attribute=".#packages.x86_64-linux.bunDeps"
eval_log="$(mktemp)"
trap 'rm -f "${eval_log}"' EXIT
if ! evaluated="$(nix eval --json "${attribute}" \
  --apply 'drv: { digest = drv.installDigest; recorded = drv.recordedHash; }' 2>"${eval_log}")"; then
  {
    echo "❌ Could not evaluate the Bun install digest (nix eval ${attribute}):"
    sed 's/^/   /' "${eval_log}"
  } >&2
  exit 1
fi

digest="$(jq -r '.digest' <<<"${evaluated}")"
recorded="$(jq -r '.recorded // empty' <<<"${evaluated}")"

if [[ -n ${recorded} ]]; then
  echo "✅ ${directory}/${digest} records the dependency hash for the current Bun install inputs"
  exit 0
fi

if [[ ${refresh} == 0 ]]; then
  cat >&2 <<MESSAGE
❌ ${directory} has no file for the current Bun install inputs.

   What 'bun install' reads (bun.lock, a package.json other than its "version", the vendored
   override files, the Bun version or the install command) has no recorded dependency hash. Without
   one the Nix build would fail ten minutes into Quick Checks with 'hash mismatch in fixed-output
   derivation'.

   This is expected after a merge that brought in another lockfile change: the two PRs added
   different files, so nothing conflicted, but the MERGED lockfile is a state neither side recorded.
   Add its file:

     scripts/validate/bun-deps-hash.sh --refresh

   It builds the dependencies, takes the 'got:' hash and writes it to the file below (and prunes the
   directory to the newest ${keep}). Then commit it:

     ${directory}/${digest}   containing   sha256-<outputHash>

   A change that touches no production dependency (a test-only package) gets the same hash as before,
   but it still has its own file.
MESSAGE
  exit 1
fi

# --refresh: find the hash by building with the placeholder the missing entry leaves behind.
build="${FY_BUN_DEPS_BUILD:-}"
if [[ -z ${build} ]]; then
  system="$(nix eval --impure --raw --expr builtins.currentSystem)"
  build="nix build '.#packages.${system}.bunDeps' --no-link"
fi
echo "▶ ${build}" >&2
build_log="$(mktemp)"
trap 'rm -f "${eval_log}" "${build_log}"' EXIT
bash -c "${build}" >"${build_log}" 2>&1 || true
got="$(sed -n 's/^[[:space:]]*got:[[:space:]]*\(sha256-[A-Za-z0-9+/]\{43\}=\)[[:space:]]*$/\1/p' "${build_log}" | head -n 1)"
if [[ -z ${got} ]]; then
  {
    echo "❌ the dependency build named no 'got:' hash, so nothing was written. Its output:"
    sed 's/^/   /' "${build_log}"
  } >&2
  exit 1
fi

# One file per digest, containing just the hash. A repeated refresh rewrites the same file, so there are no
# duplicates. Pruning keeps the newest ${keep} files (the lookup is by digest, so older ones are never needed):
# age is the commit time of the last commit touching a file, and a file git has not committed yet is the
# newest. The current digest is never pruned.
mkdir -p "${directory}"
printf '%s\n' "${got}" >"${directory}/${digest}"
# A flake reads only what git knows, so a file left untracked would still read as "no entry": stage it (never commit).
git add -- "${directory}/${digest}"
count="$(find "${directory}" -maxdepth 1 -type f | wc -l)"
if ((count > keep)); then
  now="$(date +%s)"
  for path in "${directory}"/*; do
    name="${path##*/}"
    [[ ${name} =~ ^[0-9a-f]{64}$ && ${name} != "${digest}" ]] || continue
    stamp="$(git log -1 --format=%ct -- "${path}" 2>/dev/null || true)"
    printf '%s %s\n' "${stamp:-${now}}" "${name}"
  done | sort -k1,1n -k2,2 | awk -v n="$((count - keep))" 'NR <= n' | while read -r _ name; do
    git rm -q -f --ignore-unmatch -- "${directory}/${name}"
    rm -f "${directory}/${name}"
  done
fi
echo "✅ ${directory}/${digest}: recorded ${got}"
