#!/usr/bin/env bash
set -euo pipefail

# THE TEST-BUILD SWITCH MAY BE SET BY A TEST BUILD AND BY NOTHING ELSE.
#
# `__FY_TRY_INSTANCE__` (docs/pairing.md, "Try builds") makes a daemon mint pairing codes that live two hours, ask no passkey, and
# makes the app show a red banner. It is a compile-time define that `scripts/ci/hosted-app-origin.sh` emits only when `FY_TRY_INSTANCE=1`
# is set on a TEST origin: a try origin or exactly the 5.0 preview's. This guard fails when any route that builds something other than
# a test instance could set it:
#
#   1. No workflow but `pwa-pages-try.yaml` and `pwa-pages-v5.yaml` names `FY_TRY_INSTANCE` (release*, cd, ci, pwa-pages ...).
#   2. Nothing under `scripts/release/`, `.releaserc*`, `migration/`, `.goreleaser.yaml`, `Taskfile.yaml`, `flake.nix`, `package.json`,
#      `Casks/` (Homebrew) or `tasks/` names it; and `nix/` names it ONLY in `nix/ferretry.nix`'s preview block (`definesStep`, which
#      exists only in the `-preview` derivations), never in a release package, a module, or the deb/rpm/Homebrew routes.
#   3. Under `scripts/ci/` only the one script that owns the define (and its test) names it.
#   4. Under `packages/` only the kernel's `contract/try-instance.ts` (the reader), `packages/app/vite.config.ts` (the app's define)
#      and tests name it.
#   5. The try workflow AND the preview workflow DO set it, in their build job: otherwise their apps would carry no banner.
#
# `scripts/local/try/` is the other place that sets it (the in-container compile); it is a local tool, never a CI or release route.
# The preview's daemon is compiled by `scripts/release/compile.sh` (or the nix `#preview` package) with the caller's `FY_TRY_INSTANCE=1` in
# its environment: compile.sh itself never names the switch, and the double lock in `hosted-app-origin.sh` refuses it on any other origin.
# SELF-TEST: every run first plants a violation of each rule in a throwaway tree and requires the guard to catch it.
# `--root <dir>` checks another tree and skips the self-test.

try_workflow=".github/workflows/pwa-pages-try.yaml"
name='FY_TRY_INSTANCE'
preview_workflow=".github/workflows/pwa-pages-v5.yaml"
nix_file="nix/ferretry.nix"

# The files under <root> that name the switch, one `path` per line, outside tests and dependencies.
mentions() {
  local root="$1"
  (cd "${root}" && rg -l --no-messages -e "${name}" \
    --glob '!**/node_modules/**' --glob '!**/dist/**' --glob '!**/tests/**' --glob '!**/*.test.*' --glob '!docs/**' \
    --glob '!scripts/local/**' --glob '!scripts/validate/try-instance.sh' \
    .github nix scripts packages migration Casks tasks .releaserc.yaml .releaserc.json .goreleaser.yaml Taskfile.yaml flake.nix package.json 2>/dev/null || true) | sed 's#^\./##' | sort
}

# Whether every line of <root>/nix/ferretry.nix that names the switch sits inside its preview block: from the line that opens
# `definesStep = lib.optionalString preview ''` to the first line that closes it (`      '';`). Anywhere else (a release derivation, a
# module, a helper) is refused.
nix_only_in_preview_block() {
  local file="$1/${nix_file}"
  [[ -f ${file} ]] || return 0
  awk -v name="${name}" '
    /definesStep = lib.optionalString preview '"''"'/ { inside = 1; next }
    inside && /^      '"''"';$/ { inside = 0; next }
    index($0, name) > 0 && !inside { bad = 1 }
    END { exit bad }
  ' "${file}"
}

# Whether <path> of <root> may name the switch.
allowed() {
  case "$2" in
  .github/workflows/pwa-pages-try.yaml | .github/workflows/pwa-pages-v5.yaml) return 0 ;;
  nix/ferretry.nix) nix_only_in_preview_block "$1" ;;
  scripts/ci/hosted-app-origin.sh) return 0 ;;
  packages/core/kernel/contract/try-instance.ts | packages/app/vite.config.ts) return 0 ;;
  *) return 1 ;;
  esac
}

check() {
  local root="$1" bad=0 path
  while IFS= read -r path; do
    [[ -z ${path} ]] && continue
    if ! allowed "${root}" "${path}"; then
      echo "❌ ${path} names ${name}: only a test build (try or preview) may set the test switch (scripts/validate/try-instance.sh)" >&2
      bad=1
    fi
  done < <(mentions "${root}")
  if ! rg -q --no-messages -e "${name}" "${root}/${try_workflow}" 2>/dev/null; then
    echo "❌ ${try_workflow} must set ${name} in its build job, or the try app has no test-instance banner" >&2
    bad=1
  fi
  if ! rg -q --no-messages -e "${name}" "${root}/${preview_workflow}" 2>/dev/null; then
    echo "❌ ${preview_workflow} must set ${name} in its build job, or the preview app has no test-instance banner and still asks a passkey" >&2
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
  printf 'env:\n  %s: "1"\n' "${name}" >"${dir}/${preview_workflow}"
  : >"${dir}/.github/workflows/release.yaml"
}
clean "${scratch}/clean"
check "${scratch}/clean" >/dev/null 2>&1 || {
  echo "❌ self-test: a clean tree was refused" >&2
  exit 1
}
for violation in .github/workflows/release.yaml .github/workflows/cd.yaml .github/workflows/pwa-pages.yaml nix/ferretry.nix nix/modules/x.nix \
  scripts/release/compile.sh scripts/ci/other.sh packages/x/main.ts .goreleaser.yaml Taskfile.yaml flake.nix package.json Casks/ferretry.rb; do
  clean "${scratch}/v"
  mkdir -p "$(dirname "${scratch}/v/${violation}")"
  printf 'x: %s\n' "${name}" >"${scratch}/v/${violation}"
  if check "${scratch}/v" >/dev/null 2>&1; then
    echo "❌ self-test: ${violation} naming ${name} was not caught" >&2
    exit 1
  fi
  rm -rf "${scratch}/v"
done
clean "${scratch}/nix-in"
mkdir -p "${scratch}/nix-in/nix"
printf "  definesStep = lib.optionalString preview ''\n    export %s=1\n      '';\n" "${name}" >"${scratch}/nix-in/${nix_file}"
check "${scratch}/nix-in" >/dev/null 2>&1 || {
  echo "❌ self-test: the switch inside the nix preview block was refused" >&2
  exit 1
}
clean "${scratch}/nix-out"
mkdir -p "${scratch}/nix-out/nix"
printf "  definesStep = lib.optionalString preview ''\n    export %s=1\n      '';\n  release = ''\n    export %s=1\n  '';\n" "${name}" "${name}" >"${scratch}/nix-out/${nix_file}"
if check "${scratch}/nix-out" >/dev/null 2>&1; then
  echo "❌ self-test: the switch outside the nix preview block was not caught" >&2
  exit 1
fi
clean "${scratch}/no-preview"
: >"${scratch}/no-preview/${preview_workflow}"
if check "${scratch}/no-preview" >/dev/null 2>&1; then
  echo "❌ self-test: a preview workflow that does not set ${name} was not caught" >&2
  exit 1
fi
clean "${scratch}/no-try"
: >"${scratch}/no-try/${try_workflow}"
if check "${scratch}/no-try" >/dev/null 2>&1; then
  echo "❌ self-test: a try workflow that does not set ${name} was not caught" >&2
  exit 1
fi

check "${repository}"
echo "✅ only a test build (try or preview) sets ${name}"
