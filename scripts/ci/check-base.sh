#!/usr/bin/env bash
set -euo pipefail
#
# The base the only-down checks (`ports-pending`, `after-merge`) compare against in CI. A checkout of one commit
# holds no other commit, so without this those checks hold the tree to its own baseline and never ask whether the
# baseline itself grew. The commit hook runs the same rule locally, but a hook can be skipped; CI cannot.
#
#   FY_PR_BASE_SHA   the pull request's base commit (empty on a push)
#   FY_PUSH_BEFORE   the commit before this push to main (empty or all zeros when there is none)
#
# The first commit that holds `docs/rebuild/after-merge.json` wins: the pull request's base (every pull request
# once 5.0 is on main), then the commit before a push to main. When neither holds the list (the 5.0 pull request
# itself, and the push that merges it), the base is ANCHOR: the commit that set the owner-approved baseline. A
# pull request's own earlier head is never the base, because a second push would then hide a first push that
# grew the list. The chosen commit is fetched at depth 1 and written to $GITHUB_ENV as FY_CHECK_BASE, which
# `scripts/gen/check.ts` reads as its `--base`. A base it cannot fetch fails the job.
# It also writes FY_BUDGET_BASE (see the end of this file) for scripts/validate/unit-budgets.sh.

# Only GitHub Actions starts from a one-commit checkout, so only it needs the base. Everywhere else the
# fetch is skipped, and says so: a `--depth` fetch rewrites the `shallow` file of the repository it runs in, which on
# a developer's box is the shared checkout.
# Without the file, the callers do what they do locally: scripts/gen/lib/check.ts and unit-budgets.sh read
# FY_CHECK_BASE / FY_BUDGET_BASE when set, else compare against origin/rebuild/5.0-after.
if [[ ${GITHUB_ACTIONS:-} != true ]]; then
  echo "check-base: not GitHub Actions; no fetch (a depth fetch would make the local repository shallow)"
  exit 0
fi

list="docs/rebuild/after-merge.json"
zero="0000000000000000000000000000000000000000"
# The commit that wrote the approved baseline (docs/rebuild/merge-bar.md, !A480). Never moved forward by hand.
ANCHOR="7573243d27c42a4cdb23cdfdee7bd954c911c7e6"
# Tests only (scripts/ci/check-base.test.ts): a throwaway repository cannot hold the real anchor in a one-commit CI
# checkout, so the test names its own stand-in. No workflow may set it (scripts/test/ci-sets.ts refuses one that does).
ANCHOR="${FY_CHECK_BASE_TEST_ANCHOR:-${ANCHOR}}"

# Whether a given commit holds the list, fetching it first. An empty or all-zero commit holds nothing.
holds_list() {
  [[ -n $1 && $1 != "${zero}" ]] || return 1
  git fetch --no-tags --quiet --depth=1 origin "$1" || {
    echo "❌ could not fetch ${1} for the only-down checks" >&2
    exit 1
  }
  git cat-file -e "${1}:${list}" 2>/dev/null
}

chosen="${ANCHOR}"
if holds_list "${FY_PR_BASE_SHA:-}"; then
  chosen="${FY_PR_BASE_SHA}"
elif holds_list "${FY_PUSH_BEFORE:-}"; then
  chosen="${FY_PUSH_BEFORE}"
elif ! holds_list "${ANCHOR}"; then
  echo "❌ the anchor ${ANCHOR} holds no ${list}" >&2
  exit 1
fi

echo "FY_CHECK_BASE=${chosen}" >>"${GITHUB_ENV:?GITHUB_ENV is set by GitHub Actions}"
echo "✅ only-down checks compare against ${chosen}"

# FY_BUDGET_BASE: the base `config/perf-pending.txt` may not grow from. Chosen independently of after-merge.json (an
# unrelated ledger): the pull request's base; else a push's `before`; else (workflow_dispatch, the first push of a
# branch) the tip of the default branch. A fetch that fails fails the job.
budget=""
if [[ -n ${FY_PR_BASE_SHA:-} ]]; then
  budget="${FY_PR_BASE_SHA}"
elif [[ -n ${FY_PUSH_BEFORE:-} && ${FY_PUSH_BEFORE} != "${zero}" ]]; then
  budget="${FY_PUSH_BEFORE}"
fi
if [[ -n ${budget} ]]; then
  git fetch --no-tags --quiet --depth=1 origin "${budget}" || {
    echo "❌ could not fetch ${budget} for the perf-pending ratchet" >&2
    exit 1
  }
else
  default_branch="${FY_DEFAULT_BRANCH:?FY_DEFAULT_BRANCH names the default branch (github.event.repository.default_branch)}"
  git fetch --no-tags --quiet --depth=1 origin "${default_branch}" || {
    echo "❌ could not fetch origin ${default_branch} for the perf-pending ratchet" >&2
    exit 1
  }
  budget="$(git rev-parse FETCH_HEAD)"
fi
echo "FY_BUDGET_BASE=${budget}" >>"${GITHUB_ENV}"
echo "✅ perf-pending ratchet compares against ${budget}"
