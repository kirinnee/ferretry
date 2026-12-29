#!/usr/bin/env bash
set -euo pipefail

# The cheap half of the perf scope (scripts/ci/perf-scope.ts): can this run be scoped AT ALL? Only a pull request into
# exactly rebuild/5.0-after without the `full-ci` label can (the same rule as scripts/ci/scope.ts `gate`, which the
# deciding step applies again). Every other run - a push to main, a dispatch, another base, the label - needs no Nix and
# no workspace: this step answers "run the whole perf tier" in a second and the heavy steps are skipped.
# Writes `scopable` and, when not scopable, `run=true` to GITHUB_OUTPUT. FAILS OPEN: a doubt is `scopable=true`, and
# the deciding step then fails open to a full run too.
#   FY_SCOPE_EVENT / FY_SCOPE_BASE_REF / FY_SCOPE_LABELS   as `scope.ts decide` reads them
out="${GITHUB_OUTPUT:-/dev/null}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
scoped_base="rebuild/5.0-after"
why=""
# REPORT-ONLY (owner, 2026-12-21, card I39): while `FY_TRAIN_PERF_BLOCKING` (ci.yaml workflow env, inherited by every step)
# is not 'true', a pull request's perf tier gates nothing in 5.0 and has never failed (229 runs), so it does not run on a
# pull request at all: `run=false` stops the paid 4x8 before it is requested. `main` keeps it, and the flag flipping to
# 'true' brings the scoped run back.
if [[ ${FY_SCOPE_EVENT:-} == "pull_request" && ${FY_TRAIN_PERF_BLOCKING:-} != "true" ]]; then
  echo "Perf skipped: the perf tier is report-only on a pull request (FY_TRAIN_PERF_BLOCKING is not 'true'); it runs on a push to main." | tee -a "${summary}"
  printf 'scopable=false\nrun=false\n' >>"${out}"
  exit 0
fi
if [[ ${FY_SCOPE_EVENT:-} != "pull_request" ]]; then
  why="the event is \"${FY_SCOPE_EVENT:-}\", not a pull request"
elif [[ ${FY_SCOPE_BASE_REF:-} != "${scoped_base}" ]]; then
  why="the base ref is \"${FY_SCOPE_BASE_REF:-}\"; only ${scoped_base} is scoped"
elif jq -e 'type == "array" and any(.[]; . == "full-ci")' <<<"${FY_SCOPE_LABELS:-[]}" >/dev/null 2>&1; then
  why="the pull request carries the full-ci label"
fi
if [[ -n ${why} ]]; then
  echo "Perf scope: FULL - ${why}. Every perf test runs." | tee -a "${summary}"
  printf 'scopable=false\nrun=true\n' >>"${out}"
else
  echo "Perf scope: this is a pull request into ${scoped_base} without the full-ci label: deciding from the changed files"
  printf 'scopable=true\n' >>"${out}"
fi
