#!/usr/bin/env bash
set -euo pipefail

# A change to what `bun install` reads, committed without recording its dependency hash, used to be
# found only ten minutes into Quick Checks' Nix build (`hash mismatch in fixed-output derivation`).
# This gate finds it in seconds, at pre-commit and at the start of CI, and `--refresh` fixes it.
#
# One owner. nix/bun-deps.hashes holds one `<installDigest> <outputHash>` line per lockfile state, and
# nix/ferretry.nix looks the current digest up in it (no line: the build fails with a `got:` hash). The
# file is marked merge=union in .gitattributes, so two lockfile PRs never conflict on the hash; the
# price is that after one of them merges the other has no line for the MERGED lockfile, which is what
# this gate reports and `--refresh` repairs.
#
# One list of inputs. The digest is nix/ferretry.nix's own `installDigest` (the one that names the
# dependency derivation): the lockfile, the root and workspace manifests without `version`, the
# vendored override files, the Bun version and the install command. This script evaluates that value
# and recomputes nothing, so the input list has exactly one owner and cannot drift from the build.
#
# Usage: bun-deps-hash.sh [--refresh] [--root <checkout>]    (default root: the repository this script is in)
#   --refresh  record the hash for the current digest: build the dependencies, take the `got:` hash,
#              append the line, drop duplicates and keep the newest 50 lines. Never commits or pushes.
#
# FY_BUN_DEPS_BUILD (test seam) replaces the build command `--refresh` runs; its output must carry `got: <hash>`.

keep=50
file="nix/bun-deps.hashes"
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
  echo "✅ ${file} records the dependency hash for the current Bun install inputs"
  exit 0
fi

if [[ ${refresh} == 0 ]]; then
  cat >&2 <<MESSAGE
❌ ${file} has no entry for the current Bun install inputs.

   What 'bun install' reads (bun.lock, a package.json other than its "version", the vendored
   override files, the Bun version or the install command) has no recorded dependency hash. Without
   one the Nix build would fail ten minutes into Quick Checks with 'hash mismatch in fixed-output
   derivation'.

   This is expected after a merge that brought in another lockfile change: ${file} merged
   cleanly, but the MERGED lockfile is a state neither side recorded. Add its line:

     scripts/validate/bun-deps-hash.sh --refresh

   It builds the dependencies, takes the 'got:' hash and appends this line (and prunes the file to
   the newest ${keep}). Then commit ${file}:

     ${digest} sha256-<outputHash>

   A change that touches no production dependency (a test-only package) gets the same hash as before,
   but it still has its own line.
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

# Header (every leading comment line), then the entries: the new one last, a repeated digest kept once
# at its newest position, and only the newest ${keep} (the lookup is by digest, so older ones are never needed).
next="$(mktemp)"
{
  grep '^#' "${file}" || true
  {
    grep -E '^[0-9a-f]{64} sha256-[A-Za-z0-9+/]{43}=$' "${file}" || true
    echo "${digest} ${got}"
  } | awk '{ line[NR] = $0; key[NR] = $1 }
    END {
      for (i = NR; i >= 1; i--) if (!(key[i] in seen)) { seen[key[i]] = 1; out[++n] = line[i] }
      for (i = n; i >= 1; i--) print out[i]
    }' | tail -n "${keep}"
} >"${next}"
cat "${next}" >"${file}"
rm -f "${next}"
echo "✅ ${file}: recorded ${digest} ${got}"
