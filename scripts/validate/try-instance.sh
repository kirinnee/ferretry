#!/usr/bin/env bash
set -euo pipefail

# THE TRY-BUILD SWITCH MAY BE SET BY THE TRY BUILD AND BY NOTHING ELSE.
#
# `__FY_TRY_INSTANCE__` (docs/pairing.md, "Try builds") makes a daemon mint pairing codes that live an hour and makes the
# app show a red banner. It is a compile-time define that `scripts/ci/hosted-app-origin.sh` emits only when `FY_TRY_INSTANCE=1`
# is set on a try origin. This guard fails when any route that builds something other than a try instance could set it:
#
#   1. No workflow but `.github/workflows/pwa-pages-try.yaml` names `FY_TRY_INSTANCE` (release*, cd, ci, pwa-pages, pwa-pages-v5 ...).
#   2. Nothing under `nix/`, `scripts/release/`, `.releaserc*` or `migration/` names it.
#   3. Under `scripts/ci/` only the one script that owns the define (and its test) names it.
#   4. Under `packages/` only the kernel's `contract/try-instance.ts` (the reader), `packages/app/vite.config.ts` (the app's define)
#      and tests name it.
#   5. The try workflow DOES set it, in its build job: otherwise the try app would carry no banner.
#
# `scripts/local/try/` is the other place that sets it (the in-container compile); it is a local tool, never a CI or release route.
# SELF-TEST: every run first plants a violation of each rule in a throwaway tree and requires the guard to catch it.
# `--root <dir>` checks another tree and skips the self-test.

try_workflow=".github/workflows/pwa-pages-try.yaml"
name='FY_TRY_INSTANCE'

# The files under <root> that name the switch, one `path` per line, outside tests and dependencies.
mentions() {
  local root="$1"
  (cd "${root}" && rg -l --no-messages -e "${name}" \
    --glob '!**/node_modules/**' --glob '!**/dist/**' --glob '!**/tests/**' --glob '!**/*.test.*' --glob '!docs/**' \
    --glob '!scripts/local/**' --glob '!scripts/validate/try-instance.sh' \
    .github nix scripts packages migration .releaserc.yaml .releaserc.json 2>/dev/null || true) | sed 's#^\./##' | sort
}

# Whether <path> may name the switch.
allowed() {
  case "$1" in
  .github/workflows/pwa-pages-try.yaml) return 0 ;;
  scripts/ci/hosted-app-origin.sh) return 0 ;;
  packages/core/kernel/contract/try-instance.ts | packages/app/vite.config.ts) return 0 ;;
  *) return 1 ;;
  esac
}

check() {
  local root="$1" bad=0 path
  while IFS= read -r path; do
    [[ -z ${path} ]] && continue
    if ! allowed "${path}"; then
      echo "❌ ${path} names ${name}: only the try build may set the try switch (scripts/validate/try-instance.sh)" >&2
      bad=1
    fi
  done < <(mentions "${root}")
  if ! rg -q --no-messages -e "${name}" "${root}/${try_workflow}" 2>/dev/null; then
    echo "❌ ${try_workflow} must set ${name} in its build job, or the try app has no test-instance banner" >&2
    bad=1
  fi
  return "${bad}"
}

if [[ ${1:-} == --root ]]; then
  [[ -n ${2:-} ]] || {
    echo "usage: try-instance.sh [--root <dir>]" >&2
    exit 2
  }
  check "$2"
  exit $?
fi

repository="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Self-test: a clean tree passes, and each planted violation is caught.
scratch="$(mktemp -d)"
trap 'rm -rf "${scratch}"' EXIT
clean() {
  local dir="$1"
  mkdir -p "${dir}/.github/workflows" "${dir}/nix" "${dir}/scripts/ci" "${dir}/scripts/release" "${dir}/packages/x"
  printf 'env:\n  %s: "1"\n' "${name}" >"${dir}/${try_workflow}"
  : >"${dir}/.github/workflows/release.yaml"
}
clean "${scratch}/clean"
check "${scratch}/clean" >/dev/null 2>&1 || {
  echo "❌ self-test: a clean tree was refused" >&2
  exit 1
}
for violation in .github/workflows/release.yaml .github/workflows/cd.yaml .github/workflows/pwa-pages-v5.yaml nix/ferretry.nix \
  scripts/release/compile.sh scripts/ci/other.sh packages/x/main.ts; do
  clean "${scratch}/v"
  printf 'x: %s\n' "${name}" >"${scratch}/v/${violation}"
  if check "${scratch}/v" >/dev/null 2>&1; then
    echo "❌ self-test: ${violation} naming ${name} was not caught" >&2
    exit 1
  fi
  rm -rf "${scratch}/v"
done
clean "${scratch}/no-try"
: >"${scratch}/no-try/${try_workflow}"
if check "${scratch}/no-try" >/dev/null 2>&1; then
  echo "❌ self-test: a try workflow that does not set ${name} was not caught" >&2
  exit 1
fi

check "${repository}"
echo "✅ only the try build sets ${name}"
