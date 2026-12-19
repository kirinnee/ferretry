#!/usr/bin/env bash
# Ready CI's first job: does the head commit carry a local proof of THIS tree? (docs/standards/ci-cd/merge-train.md)
#
# The check itself is scripts/ci/local-proof-check.ts (owner of the trailer format and of every comparison); this script only
# runs it on GitHub's runner and hands its one failure line to the `Ready CI` status as the job output `line`:
#   no local proof for tree <T>: run task ci:prove and push
# Exit status is the checker's, so a missing or false proof fails the job and no paid job needs to start.
set -euo pipefail

head_sha=${HEAD_SHA:?head SHA required}
base_ref=${BASE_REF:?base ref required}
output=${GITHUB_OUTPUT:-/dev/null}

# The checkout holds every branch (fetch-depth 0); make sure the base is there under the name the checker uses.
git fetch --quiet --no-tags origin "+refs/heads/${base_ref}:refs/remotes/origin/${base_ref}"

log="$(mktemp)"
trap 'rm -f "${log}"' EXIT
if bun scripts/ci/local-proof-check.ts check --base "origin/${base_ref}" --head "${head_sha}" 2>"${log}"; then
  cat "${log}" >&2
  exit 0
fi
cat "${log}" >&2
# The checker's first stderr line is the whole sentence; anything else it prints is the reason. A crash with no line at
# all still names the tree and the command (a status description is one line, at most 140 characters).
line="$(head -n 1 "${log}")"
if [[ ${line} != "no local proof for tree "* ]]; then
  line="no local proof for tree $(git rev-parse "${head_sha}^{tree}" 2>/dev/null || echo "${head_sha}"): run task ci:prove and push"
fi
printf 'line=%s\n' "${line}" >>"${output}"
echo "::error::${line}"
exit 1
