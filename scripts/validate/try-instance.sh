#!/usr/bin/env bash
set -euo pipefail

# THE TEST-BUILD SWITCH MAY BE SET BY A TEST DAEMON BUILD AND BY NOTHING ELSE. NO APP BUILD SETS IT.
#
# `__FY_TRY_INSTANCE__` (docs/pairing.md, "Try builds") makes a daemon mint pairing codes that live two hours, ask no passkey,
# and the daemon says so on `GET /v1/health` (`testInstance`), which an app reads PER MACHINE to skip its passkey prompts and draw the red banner for
# THAT machine alone (docs/grants.md, "Test builds"). It is a compile-time define of the DAEMON that `scripts/ci/hosted-app-origin.sh` emits only when `FY_TRY_INSTANCE=1`
# is set on a TEST origin: a try origin or exactly the 5.0 preview's. This guard fails when any route that builds something other than
# a test instance could set it:
#
#   1. No workflow names `FY_TRY_INSTANCE` (release*, cd, ci, pwa-pages*, ...): the hosted apps are one bundle for every machine, a real
#      5.0 release candidate included, so none of them may be a test build.
#   2. Nothing under `scripts/release/`, `.releaserc*`, `migration/`, `.goreleaser.yaml`, `Taskfile.yaml`, `flake.nix`, `package.json`,
#      `Casks/` (Homebrew) or `tasks/` names it; and `nix/` names it ONLY in `nix/ferretry.nix`'s test block (`tryInstanceStep`, which
#      is empty in every derivation but `-preview`): never in the real build of the same app (`definesStep` is shared by both),
#      a release package, a module, or the deb/rpm/Homebrew routes.
#   3. Under `scripts/ci/` only the one script that owns the define (and its test) names it.
#   4. Under `packages/` only the kernel's `contract/try-instance.ts` (the reader) and tests name it; in particular not the app's build
#      (`packages/app/vite.config.ts` defines nothing of it).
#   5. The try workflow AND the preview workflow must NOT set it: a bundle built with it would skip every machine's passkey, which a
#      real daemon enforces, and strand a device with no way to enrol or unlock.
#
# `scripts/local/try/` is the other place that sets it (the in-container compile); it is a local tool, never a CI or release route.
# The preview's daemon is compiled by `scripts/release/compile.sh --preview-test-build` (or the nix `#preview` package) with the caller's `FY_TRY_INSTANCE=1` in
# its environment: compile.sh itself never names the switch, and `hosted-app-origin.sh` refuses it on the default address without that argument, with any release tag, and on any other origin.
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
    --glob '!scripts/local/**' --glob '!scripts/validate/try-instance.sh' --glob '!scripts/validate/hosted-app-origin.sh' \
    .github nix scripts packages migration Casks tasks .releaserc.yaml .releaserc.json .goreleaser.yaml Taskfile.yaml flake.nix package.json 2>/dev/null || true) | sed 's#^\./##' | sort
}

# `scripts/validate/hosted-app-origin.sh` is left out of the search like this script: it only ASSERTS about the evaluated nix builds (`-preview` has the switch,
# the real build has not) and sets nothing.

# Whether every line of <root>/nix/ferretry.nix that names the switch sits inside its test block, and the block is well formed: ONE block,
# opened by a line that is exactly `tryInstanceStep = lib.optionalString testInstance ''` (any indentation, nothing after it) and closed by the
# first line that is only `'';` (any indentation). Refused: a naming line outside the block (the shared `definesStep` that the real `-v5`
# build runs too, a release derivation, a module, a helper), a block that is never closed (it would swallow the rest of the file), and a second
# block (the guard reads the first; a second is somewhere else to hide the switch). The block names the switch on EXACTLY one line: none
# means the test build does not set it, two means a repeat or a comment that a later edit could turn into a second setting.
nix_only_in_preview_block() {
  local file="$1/${nix_file}"
  [[ -f ${file} ]] || return 0
  awk -v name="${name}" -v quote="''" '
    $0 ~ ("^[ \t]*tryInstanceStep = lib\\.optionalString testInstance " quote "[ \t]*$") {
      if (inside || opened) bad = 1
      inside = 1; opened = 1; next
    }
    inside && index($0, name) > 0 { named++ }
    inside && $0 ~ ("^[ \t]*" quote ";[ \t]*$") { inside = 0; next }
    index($0, name) > 0 && !inside { bad = 1 }
    END { if (inside || (opened && named != 1)) bad = 1; exit bad }
  ' "${file}"
}

# Whether <path> of <root> may name the switch.
allowed() {
  case "$2" in
  nix/ferretry.nix) nix_only_in_preview_block "$1" ;;
  scripts/ci/hosted-app-origin.sh) return 0 ;;
  packages/core/kernel/contract/try-instance.ts) return 0 ;;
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
  printf 'env:\n  OTHER: "1"\n' >"${dir}/${try_workflow}"
  printf 'env:\n  OTHER: "1"\n' >"${dir}/${preview_workflow}"
  : >"${dir}/.github/workflows/release.yaml"
}
clean "${scratch}/clean"
check "${scratch}/clean" >/dev/null 2>&1 || {
  echo "❌ self-test: a clean tree was refused" >&2
  exit 1
}
for violation in .github/workflows/release.yaml .github/workflows/cd.yaml .github/workflows/pwa-pages.yaml .github/workflows/pwa-pages-try.yaml .github/workflows/pwa-pages-v5.yaml packages/app/vite.config.ts nix/ferretry.nix nix/modules/x.nix \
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
printf "  tryInstanceStep = lib.optionalString testInstance ''\n    export %s=1\n      '';\n" "${name}" >"${scratch}/nix-in/${nix_file}"
check "${scratch}/nix-in" >/dev/null 2>&1 || {
  echo "❌ self-test: the switch inside the nix test block was refused" >&2
  exit 1
}
clean "${scratch}/nix-out"
mkdir -p "${scratch}/nix-out/nix"
printf "  tryInstanceStep = lib.optionalString testInstance ''\n    export %s=1\n      '';\n  release = ''\n    export %s=1\n  '';\n" "${name}" "${name}" >"${scratch}/nix-out/${nix_file}"
if check "${scratch}/nix-out" >/dev/null 2>&1; then
  echo "❌ self-test: the switch outside the nix test block was not caught" >&2
  exit 1
fi
# The real -v5 build runs `definesStep` too: the switch written into it  is the one mistake that makes the real build a test build.
clean "${scratch}/nix-v5"
mkdir -p "${scratch}/nix-v5/nix"
printf "  tryInstanceStep = lib.optionalString testInstance ''\n    export %s=1\n      '';\n  definesStep = ''\n    export %s=1\n      '';\n" "${name}" "${name}" >"${scratch}/nix-v5/${nix_file}"
if check "${scratch}/nix-v5" >/dev/null 2>&1; then
  echo "❌ self-test: the switch inside definesStep (which the real build also runs) was not caught" >&2
  exit 1
fi
# The block must be well formed: never left open (it would swallow the rest of the file), never a second one, and a closing line at any indentation counts.
open="  tryInstanceStep = lib.optionalString testInstance ''\n    export %s=1\n"
for shape in unclosed second twice; do
  clean "${scratch}/nix-${shape}"
  mkdir -p "${scratch}/nix-${shape}/nix"
  case ${shape} in
  unclosed) body="${open}  other = x %s;\n" ;;
  second) body="${open}      '';\n  other = 1;\n${open}      '';\n" ;;
  twice) body="${open}    # %s again\n      '';\n" ;;
  esac
  # shellcheck disable=SC2059 # the format is built from the shapes above
  printf "${body}" "${name}" "${name}" >"${scratch}/nix-${shape}/${nix_file}"
  if check "${scratch}/nix-${shape}" >/dev/null 2>&1; then
    echo "❌ self-test: a nix test block that is ${shape} was not caught" >&2
    exit 1
  fi
done
clean "${scratch}/nix-indent"
mkdir -p "${scratch}/nix-indent/nix"
# shellcheck disable=SC2059 # the format is the block opener above
printf "${open}  '';\n" "${name}" >"${scratch}/nix-indent/${nix_file}"
check "${scratch}/nix-indent" >/dev/null 2>&1 || {
  echo "❌ self-test: a well formed nix test block with a differently indented closing line was refused" >&2
  exit 1
}
check "${repository}"
echo "✅ only a test daemon build (try or preview) sets ${name}; no hosted app does"
