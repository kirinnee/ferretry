#!/usr/bin/env bash
set -euo pipefail

# `task pr:ready <n>` and `task pr:reviewing <n>`: the two labels a pull request into rebuild/5.0-after moves between
# (docs/standards/ci-cd/merge-train.md). Each run by the one role that needs it, so nobody has to remember the grammar.
#
#   pr-label.sh ready <n>      READY: the head must carry a Local-Proof trailer for its own tree (printing the fix if
#                              not), then removes `reviewing` and adds `ready`.
#   pr-label.sh reviewing <n>  a review round starts: adds `reviewing`, removes `ready` (a PR in review is not eligible).
#
# `ready` checks the TRAILER only (its tree, its base, its fields), because the scope digest needs a checkout of the
# head with its dependencies; Ready CI re-checks that part. The failure line is exactly
# `no local proof for tree <T>: run task ci:prove and push`.
#
# Inputs: GH_REPO (gh's own override) and FY_PROOF_REMOTE (default origin).

verb="${1:-}"
number="${2:-}"
[[ ${verb} == ready || ${verb} == reviewing ]] ||
  { echo "usage: $0 ready|reviewing <pull request number>" >&2 && exit 2; }
[[ ${number} =~ ^[1-9][0-9]*$ ]] ||
  { echo "❌ a pull request number is required, e.g. task pr:${verb} -- 3650" >&2 && exit 2; }

remote="${FY_PROOF_REMOTE:-origin}"
root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

if [[ ${verb} == reviewing ]]; then
  gh pr edit "${number}" --add-label reviewing --remove-label ready
  echo "✅ #${number} is in review (label reviewing)"
  exit 0
fi

# ready: the head and its base, then the proof.
info="$(gh pr view "${number}" --json headRefOid,baseRefName,state --jq '[.headRefOid, .baseRefName, .state] | @tsv')"
IFS=$'\t' read -r head base state <<<"${info}"
[[ ${state} == OPEN ]] || { echo "❌ #${number} is ${state}, not open" >&2 && exit 1; }
[[ -n ${head} && -n ${base} ]] || { echo "❌ could not read the head and base of #${number}" >&2 && exit 1; }

git fetch --quiet "${remote}" "refs/pull/${number}/head" "refs/heads/${base}:refs/remotes/${remote}/${base}" ||
  { echo "❌ could not fetch #${number} and ${base} from ${remote}" >&2 && exit 1; }
git cat-file -e "${head}^{commit}" 2>/dev/null ||
  { echo "❌ the head ${head} of #${number} is not among the fetched objects" >&2 && exit 1; }

if ! bun "$(dirname "${BASH_SOURCE[0]}")/../ci/local-proof-check.ts" check --trailer-only --base "${remote}/${base}" --head "${head}"; then
  echo "   the author runs this on the PR branch: task ci:prove, then pushes" >&2
  exit 1
fi
gh pr edit "${number}" --remove-label reviewing --add-label ready
echo "✅ #${number} is ready (label ready)"
