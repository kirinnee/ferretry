#!/usr/bin/env bash
set -euo pipefail
#
# THE INTEGRATION SCOPE DECISION (docs/standards/ci-cd, "Integration scope"): one job decides once, so the shards and the judge
# read the SAME decision. It writes coverage/ci/scope-int.json (uploaded as the `int-scope` artifact) and two job outputs:
#
#   mode    scoped | full
#   parts   the matrix of `int-shards`: ["all"] (one job, every group) or ["a","b"] (the full set's two jobs)
#
# It never fails the job over a doubt: whatever goes wrong - scope.ts crashing, a shape it cannot read, a value outside the two
# allowed - is FULL and the full set's two jobs, said out loud. scope.ts reads the same FY_SCOPE_* environment Quick's decision
# reads (the event, the base ref and sha, the head sha, the labels), with FY_SCOPE_TIER=int: for the integration tier the
# `full-ci` label is no reason for FULL, because it is what turns the tier on.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
output="${GITHUB_OUTPUT:-/dev/null}"
decision=coverage/ci/scope-int.json
mkdir -p coverage/ci
rm -f "${decision}"

[[ ${FY_CI_SETUP_DONE:-} == 1 ]] || ./scripts/ci/setup.sh
export FY_SCOPE_TIER=int
bun scripts/ci/scope.ts decide "${decision}" || {
  echo "Integration scope: FULL - scope.ts crashed. Every integration test runs." | tee -a "${summary}"
  rm -f "${decision}"
}
# A decision file always exists after this point: the downloaders and the judge read it.
if ! jq -e '.mode == "scoped" or .mode == "full"' "${decision}" >/dev/null 2>&1; then
  printf '{\n  "mode": "full",\n  "reason": "no readable scope decision was written"\n}\n' >"${decision}"
fi
mode="$(jq -r '.mode' "${decision}")"

reasons="$(mktemp)"
trap 'rm -f "${reasons}"' EXIT
parts="$(bun scripts/ci/scope.ts int-shape "${decision}" 2>"${reasons}")" || parts='["a","b"]'
# Only these two matrices exist, and one job is only ever the answer for a SCOPED decision.
[[ ${mode} == scoped && ${parts} == '["all"]' ]] || parts='["a","b"]'
tee -a "${summary}" <"${reasons}"
echo "Integration shape: ${parts}" | tee -a "${summary}"
{
  printf 'mode=%s\n' "${mode}"
  printf 'parts=%s\n' "${parts}"
} >>"${output}"
