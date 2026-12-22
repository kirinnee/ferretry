#!/usr/bin/env bash
set -euo pipefail

# The merge-tree NODE proof of the One Folder rules, run on a test server (docs/standards/ci-cd, "One Folder").
#
# `.github/workflows/one-folder.yaml` is gone (owner, 2026-12-21, task I39: 831 runs on 77 pull requests, 43% red, nothing
# waited on it). The rules stay; they run HERE, against the node's own base, beside `scripts/ci/quick.sh --static`:
#   1. scripts/ci/one-folder.ts         every file outside the home package is named under `## Outside files`
#   2. scripts/ci/composition-guard.ts  every edited composition.tsv file is named under `## Contract change`
#   3. scripts/ci/size-churn.ts         source size/churn limits; excess added test lines need `## Test size`
# All three read the pull request body, so pass it: --body-file <file> (or FY_ONE_FOLDER_PR_BODY in the environment).
# Without a body the rules still run and fail on exactly what a PR with an empty body would fail on.
#
# Usage: scripts/ci/node-proof-folder.sh [--base <ref>] [--head <ref>] [--body-file <file>]
#   --base       the node's base: its parent in the tree (default origin/rebuild/5.0-after)
#   --head       the commit under test (default HEAD)
# Every rule runs even when an earlier one failed, so one run shows every verdict. Exit: 0 all hold, 1 a rule failed,
# 2 a broken invocation.
base=origin/rebuild/5.0-after
head=HEAD
body_file=""
while [[ $# -gt 0 ]]; do
  case $1 in
  --base)
    base=${2:?--base needs a ref}
    shift 2
    ;;
  --head)
    head=${2:?--head needs a ref}
    shift 2
    ;;
  --body-file)
    body_file=${2:?--body-file needs a path}
    shift 2
    ;;
  *)
    echo "usage: node-proof-folder.sh [--base <ref>] [--head <ref>] [--body-file <file>]" >&2
    exit 2
    ;;
  esac
done

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"
base_sha="$(git rev-parse --verify --quiet "${base}^{commit}")" || {
  echo "❌ node-proof-folder: unknown base '${base}'" >&2
  exit 2
}
head_sha="$(git rev-parse --verify --quiet "${head}^{commit}")" || {
  echo "❌ node-proof-folder: unknown head '${head}'" >&2
  exit 2
}
if [[ -n ${body_file} ]]; then
  [[ -r ${body_file} ]] || {
    echo "❌ node-proof-folder: cannot read ${body_file}" >&2
    exit 2
  }
  FY_ONE_FOLDER_PR_BODY="$(cat "${body_file}")"
fi

# The scripts check for a pull request into the rule's base; a node proof is that, whatever the node's own base is, so
# the event and ref are the rule's own (a caller that already knows the real base ref, ci.yaml `folder`, passes it in
# FY_ONE_FOLDER_BASE_REF and a `main` pull request is then "nothing to check") and the SHAs are the node's.
export FY_ONE_FOLDER_EVENT=pull_request
export FY_ONE_FOLDER_BASE_REF="${FY_ONE_FOLDER_BASE_REF:-rebuild/5.0-after}"
export FY_ONE_FOLDER_BASE_SHA="${base_sha}"
export FY_ONE_FOLDER_HEAD_SHA="${head_sha}"
export FY_ONE_FOLDER_PR_BODY="${FY_ONE_FOLDER_PR_BODY:-}"

status=0
for script in one-folder composition-guard size-churn; do
  echo "── ${script} (base ${base_sha:0:10}, head ${head_sha:0:10})"
  bun "scripts/ci/${script}.ts" || status=1
done
exit "${status}"
