#!/usr/bin/env bash
set -euo pipefail

# Typecheck every workspace project.
#
# The root includes core/plugin app halves and their app tests, with React JSX
# and the same DOM libraries as packages/app. The shell itself is checked against
# its own config. Any other package carrying a tsconfig is checked too, at any
# depth. Pending app ports have explicit, documented exclusions in tsconfig.json.
#
# EVERY WORKSPACE PACKAGE IS CHECKED, and that is proved rather than assumed: a
# package (from the root manifest's `workspaces` globs) with no tsconfig of its own
# must have its TypeScript files in the root project's file list, so a new package
# that no project includes fails here instead of going unchecked.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

tsc="./node_modules/.bin/tsc"
[ ! -x "${tsc}" ] && echo "❌ typescript is not installed: ${tsc}" >&2 && exit 1

# A BOUNDED NUMBER OF TYPECHECKS AT A TIME ON THIS MACHINE.
#
# A `tsc` over this workspace peaks at 10-11 GB cold (about 3-6 GB incremental; 2026-12-09, Linux x64) and uses
# every core for about a minute, and the pre-commit hook runs this script on every commit. A machine running many
# agents in many worktrees commits from several of them at once, so a run takes a slot in a per-user lock first
# and the others wait for one. ONE slot was the first bound and it became the queue (twenty worktrees committing
# waited twenty typechecks, 40-90 minutes); the number of slots is now what the box can really carry — memory AND
# idle cores, between 1 and 4 — and is computed by scripts/local/typecheck-lock.sh, which also owns how a slot is
# taken. A busy or unreadable machine gets one slot, never none.
#
# The lock lives in a directory only this user can write: `$XDG_RUNTIME_DIR`, else
# `${XDG_CACHE_HOME:-$HOME/.cache}/ferretry` (created 0700). Never a predictable
# path in a shared `/tmp`, where another user could pre-create the directory and
# plant links in it. A directory is used only if it is a real directory (not a
# symlink), owned by this user, and not group/other-writable; if none qualifies the
# check runs WITHOUT the lock and says why — a commit is never failed over the lock.
#
# That validation is BEST EFFORT and deliberately small: it checks the leaf only, and
# a slot is opened by path with an append-open, which writes no byte and cannot
# truncate. The script writes NOTHING into the lock directory (no holder note). A lock
# path that is a symlink or anything but a regular file (a FIFO would block the open
# forever, a dangling link would have its target created) is refused BEFORE the open,
# with a warning and an unlocked run.
#
# Residual, accepted: that check-then-open gap, like the directory check itself, can
# only be exploited by someone who can write in (or swap) the user-owned 0700
# directory — in practice the user, or an owner of a parent directory. At worst they
# defeat the bound (more checks at once — the behaviour before the lock existed),
# make the open block, or leave an empty file created; they can never truncate or
# write to an existing file.
#
# The wait is bounded: at most `TYPECHECK_LOCK_WAIT` seconds (600 by default), then
# the check runs anyway rather than failing a commit over a stuck neighbour. CI runs
# one check per job, so it never takes a slot; neither does a machine without
# `flock` (macOS ships none), which runs as before.
#
# A check started from inside a locked one (a hook calling a hook) inherits
# descriptor 9, an open file description the ancestor already holds a slot on; the
# helper reuses it. No environment marker is involved, so a descendant that closed
# descriptor 9 simply takes a slot like anyone else.
lock_wait="${TYPECHECK_LOCK_WAIT:-600}"

# shellcheck source=scripts/local/typecheck-lock.sh
source "${root_dir}/scripts/local/typecheck-lock.sh"

# Succeeds when "$1" is a directory only this user can write, creating it (0700)
# if it is absent. A concurrent first run creating it too is expected, not an error.
trusted_lock_dir() {
  local candidate="$1"
  [ -n "${candidate}" ] || return 1
  if [ ! -e "${candidate}" ] && [ ! -L "${candidate}" ]; then
    mkdir -p "$(dirname "${candidate}")" 2>/dev/null || true
    mkdir -m 700 "${candidate}" 2>/dev/null || true
  fi
  [ -d "${candidate}" ] && [ ! -L "${candidate}" ] && [ -O "${candidate}" ] || return 1
  [ -z "$(find "${candidate}" -maxdepth 0 \( -perm -020 -o -perm -002 \) 2>/dev/null)" ]
}

if [ -z "${CI:-}" ] && command -v flock >/dev/null 2>&1; then
  lock_dir=""
  for candidate in "${XDG_RUNTIME_DIR:-}" "${HOME:+${XDG_CACHE_HOME:-${HOME}/.cache}/ferretry}"; do
    if trusted_lock_dir "${candidate}"; then
      lock_dir="${candidate}"
      break
    fi
  done
  product="$(jq -r '.name // empty' package.json 2>/dev/null)" || product=""

  if [ -z "${lock_dir}" ] || [ -z "${product}" ]; then
    echo '⚠️  no trusted per-user directory for the typecheck lock (need an own-only directory under XDG_RUNTIME_DIR or ~/.cache, and a package name); checking without it' >&2
  else
    cores="$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || true)"
    slots="$(typecheck_slot_count /proc/meminfo /proc/loadavg "${cores}")"
    typecheck_take_slot "${lock_dir}" "${product}" "${slots}" "${lock_wait}"
  fi
fi

# INCREMENTAL BY DEFAULT, PER WORKTREE. One `tsbuildinfo` per project under this worktree's own git-ignored
# `node_modules/.cache/fy-tsc` (never shared between worktrees: each one's files differ). tsc still checks every
# project; it only skips files whose own text and dependencies' signatures are unchanged — measured on this
# workspace: cold 109 s / 516 CPU-s, no edit 19 s / 87 CPU-s, one edited file 65 s / 187 CPU-s. An explicit
# `FY_TSC_CACHE_DIR` (CI sets one) wins; `FY_TSC_CACHE_DIR=` (empty) turns it off and checks from scratch.
if [ -z "${CI:-}" ] && [ -z "${FY_TSC_CACHE_DIR+x}" ] && [ -d node_modules ]; then
  FY_TSC_CACHE_DIR="${root_dir}/node_modules/.cache/fy-tsc"
fi

# The hosts import the git-ignored generated registries, so they are regenerated before anything is checked.
./scripts/local/gen.sh

# The repository's own Bun scripts (gates, CI helpers, release tooling) are a project of their own.
# scripts/gen (the registry generator and the 5.0 checks) is its own project, with its own includes.
projects=(tsconfig.json scripts/tsconfig.json scripts/gen/tsconfig.json)
while IFS= read -r project; do
  projects+=("${project}")
done < <(find packages -path '*/node_modules' -prune -o -name tsconfig.json -print | sort)

# The one-time converter folders under `migration/` import v5 contracts (`@ferretry/*/contract`) but are not workspace
# packages, so no project above reached them: a contract export deleted by one pull request broke a converter's typecheck
# on the base branch (TS2305) while every check on that pull request was green. They are checked here, on every pull
# request. A tool has its own lockfile, so its few dependencies are installed first (a frozen install: it changes no
# lockfile and fails when the lockfile is stale). Found by glob, never named: the isolation gate keeps the tool's name out.
for tool in migration/*/; do
  tool="${tool%/}"
  [ -f "${tool}/tsconfig.json" ] || continue
  [ -d "${tool}/node_modules" ] || (cd "${tool}" && bun install --frozen-lockfile)
  projects+=("${tool}/tsconfig.json")
  [ -f "${tool}/fixtures/tsconfig.json" ] && projects+=("${tool}/fixtures/tsconfig.json")
done

mapfile -t workspace_packages < <(
  jq -r '.workspaces[]' package.json | while IFS= read -r glob; do
    for dir in ${glob}; do [ -f "${dir}/package.json" ] && printf '%s\n' "${dir}"; done
  done | sort -u
)
[ "${#workspace_packages[@]}" -eq 0 ] && echo "❌ no workspace packages found from package.json workspaces" >&2 && exit 1
root_files="$("${tsc}" -p tsconfig.json --listFilesOnly | sed "s#^${root_dir}/##")"
# Check every app source, not merely the first source in its workspace package.
# A checked manifest must never hide an unchecked TSX view in that same package.
printf '%s\n' "${root_files}" | bun scripts/validate/typecheck-apps.ts
uncovered=()
for package in "${workspace_packages[@]}"; do
  [ -f "${package}/tsconfig.json" ] && continue
  # App sources have just been checked individually, including the exact pending-port exceptions.
  # Use a non-app source for the package-level proof, so an explicitly pending app/index.ts is not
  # mistaken for an entirely unchecked package. A new unchecked app file fails the check above.
  sources="$(git ls-files -co --exclude-standard -- "${package}/*.ts" "${package}/*.tsx" |
    awk '$0 !~ /^packages\/(core|plugins)\/[^/]+\/(app\/|tests\/(unit|support)\/app\/)/' | sed -n 1p)"
  [ -z "${sources}" ] && continue
  grep -qxF -- "${sources}" <<<"${root_files}" || uncovered+=("${package} (${sources})")
done
if [ "${#uncovered[@]}" -gt 0 ]; then
  echo "❌ these workspace packages are in no typecheck project (add a tsconfig.json, or include them in the root):" >&2
  printf '   %s\n' "${uncovered[@]}" >&2
  exit 1
fi

# The projects share no output, so they are checked side by side: 121 s one after another, 45 s with four at once
# (a 32-core server, 2026-12-21). `FY_TSC_JOBS` says how many; one on a developer's machine, whose slots above already
# bound how many checks run there.
check_project() {
  local project="$1" log="$2"
  if [[ -n ${FY_TSC_CACHE_DIR:-} ]]; then
    "${tsc}" --noEmit --incremental --tsBuildInfoFile "${FY_TSC_CACHE_DIR}/${project//\//-}.tsbuildinfo" -p "${project}" >"${log}" 2>&1
  else
    "${tsc}" --noEmit -p "${project}" >"${log}" 2>&1
  fi
}
[[ -n ${FY_TSC_CACHE_DIR:-} ]] && mkdir -p "${FY_TSC_CACHE_DIR}"
jobs_at_once="${FY_TSC_JOBS:-$([ -n "${CI:-}" ] && echo 4 || echo 1)}"
logs="$(mktemp -d)"
trap 'rm -rf "${logs}"' EXIT
pids=()
for index in "${!projects[@]}"; do
  while [ "$(jobs -rp | wc -l)" -ge "${jobs_at_once}" ]; do wait -n || true; done
  check_project "${projects[index]}" "${logs}/${index}" &
  pids+=("$!")
done
failed=()
for index in "${!projects[@]}"; do
  wait "${pids[index]}" || failed+=("${projects[index]}")
  cat "${logs}/${index}"
done
if [ "${#failed[@]}" -gt 0 ]; then
  echo "❌ typecheck failed: ${failed[*]}" >&2
  exit 1
fi

echo "✅ Typecheck passed: ${projects[*]} (covering ${#workspace_packages[@]} workspace packages)"
