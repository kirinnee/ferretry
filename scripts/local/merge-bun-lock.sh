#!/usr/bin/env bash
set -euo pipefail

# Git merge driver for bun.lock: `git merge` of the base into a branch resolves a lockfile that both sides changed by
# regenerating it, instead of stopping on a conflict nobody should resolve by hand.
#
#   merge.bun-lock.driver = scripts/local/merge-bun-lock.sh %O %A %B
#
# The devshell's shellHook sets that config (nix/git-hooks/install.sh) and `.gitattributes` says `bun.lock merge=bun-lock`.
#
# HOW. The lockfile is a cache of what the workspace package.json files ask for, so the merged lockfile is the one `bun install
# --lockfile-only` writes for the MERGED package.json files. Those files are not on disk yet while Git runs a driver, so this
# merges them itself: the root and every workspace package.json, three-way (`git merge-file`) between the merge base, HEAD and
# MERGE_HEAD, into a scratch directory; starts from the incoming side's lockfile (so every resolution it already pins stays
# pinned) and lets bun add what the merged files ask for. The result replaces the lockfile.
#
# WHEN IT STEPS ASIDE. Any problem exits 1, which leaves the lockfile as an ordinary conflict, exactly as before: no `bun` on
# PATH, a merge whose other side it cannot name (an octopus merge, a rebase, a cherry-pick, a stash), a package.json both sides changed in the same lines, or
# bun failing (no network). This is a merge driver of the local checkout: GitHub merges on its own side and never runs it, so a
# pull request whose lockfile conflicts stays "dirty" there until somebody merges the base in locally (which now resolves).

theirs_lock="${3:?usage: merge-bun-lock.sh <base> <ours> <theirs>}"
ours_lock="${2:?usage: merge-bun-lock.sh <base> <ours> <theirs>}"

fail() {
  echo "merge-bun-lock: $* - leaving bun.lock as a conflict" >&2
  exit 1
}

command -v bun >/dev/null 2>&1 || fail "bun is not on PATH"
# Git has not written MERGE_HEAD while a driver runs. The incoming commit is the one `git merge <ref>` was told to merge, which
# Git leaves in GIT_REFLOG_ACTION ("merge origin/rebuild/5.0-after"); a pull leaves its fetch in FETCH_HEAD.
theirs_ref=""
for word in ${GIT_REFLOG_ACTION:-}; do
  [ "${word}" = "merge" ] && continue
  theirs_ref="$(git rev-parse --verify --quiet "${word}^{commit}" || true)"
  [ -n "${theirs_ref}" ] && break
done
[ -n "${theirs_ref}" ] || theirs_ref="$(git rev-parse --verify --quiet 'FETCH_HEAD^{commit}' || true)"
[ -n "${theirs_ref}" ] || fail "could not tell which commit is being merged (GIT_REFLOG_ACTION='${GIT_REFLOG_ACTION:-}')"
base_ref="$(git merge-base HEAD "${theirs_ref}")" || fail "no merge base"

scratch="$(mktemp -d)"
trap 'rm -rf "${scratch}"' EXIT

# Every file bun reads to build the lockfile: the root and each workspace package.json, from any of the three commits.
workspace_files='^(package\.json|packages/([^/]+|core/[^/]+|plugins/[^/]+)/package\.json)$'
paths="$(for ref in "${base_ref}" HEAD "${theirs_ref}"; do git ls-tree -r --name-only "${ref}"; done | grep -E "${workspace_files}" | sort -u)"
[ -n "${paths}" ] || fail "no package.json found"

show() { git show "$1:$2" 2>/dev/null || true; }

while IFS= read -r path; do
  mkdir -p "${scratch}/side" "${scratch}/tree/$(dirname "${path}")"
  show "${base_ref}" "${path}" >"${scratch}/side/base"
  show HEAD "${path}" >"${scratch}/side/ours"
  show "${theirs_ref}" "${path}" >"${scratch}/side/theirs"
  git merge-file -p "${scratch}/side/ours" "${scratch}/side/base" "${scratch}/side/theirs" >"${scratch}/side/merged" ||
    fail "${path} conflicts between the two sides"
  # An empty result is a file one side deleted: bun must not see it.
  [ -s "${scratch}/side/merged" ] && cp "${scratch}/side/merged" "${scratch}/tree/${path}"
done <<<"${paths}"

cp "${theirs_lock}" "${scratch}/tree/bun.lock"
(cd "${scratch}/tree" && bun install --lockfile-only --ignore-scripts >"${scratch}/bun.log" 2>&1) ||
  fail "bun install --lockfile-only failed: $(tail -n 3 "${scratch}/bun.log" | tr '\n' ' ')"

cp "${scratch}/tree/bun.lock" "${ours_lock}"
echo "merge-bun-lock: regenerated bun.lock for the merged package.json files" >&2
