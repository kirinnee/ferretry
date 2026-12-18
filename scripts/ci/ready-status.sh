#!/usr/bin/env bash
# The `Ready CI` commit status of a pull request into rebuild/5.0-after (docs/standards/ci-cd/merge-train.md).
#   pending   Ready CI started on this exact head
#   drop      a push while `ready` was on: remove the label, say why, pending until the label is added again
#   verdict   local-proof, Quick, Static and the counters on this exact head -> success or failure
#   judge     the verdict, printed and not posted (a saved needs document, and the tests)
# `Ready CI` is the status a member pull request carries; the merge gate is `Train CI` (full-status.sh), which no member has.
set -euo pipefail

mode=${1:?pending, drop, verdict or judge required}
# FY_STATUS_DRY_RUN=1 prints each write instead of making it (the tests); FY_STATUS_NEWER_RUN=true|false stands in for the
# "is there a newer run for this head" lookup there.
dry=${FY_STATUS_DRY_RUN:-}

post() { # state description
  if [[ -n ${dry} ]]; then
    printf 'POST Ready CI %s — %s\n' "$1" "$2"
    return 0
  fi
  gh api --method POST "repos/${GITHUB_REPOSITORY:?repository required}/statuses/${HEAD_SHA:?head SHA required}" \
    -f context='Ready CI' -f state="$1" -f description="$2" \
    -f target_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID:?run id required}" >/dev/null
}

case "${mode}" in
pending)
  post pending 'Ready CI is running on this head'
  ;;
drop)
  if [[ -n ${dry} ]]; then
    echo "REMOVE label ready"
  else
    # Read labels first: deleting an already absent label is a 404, not another failure.
    if [[ "$(gh api "repos/${GITHUB_REPOSITORY:?repository required}/issues/${PR_NUMBER:?PR number required}/labels" --jq 'any(.[]; .name == "ready")')" == true ]]; then
      gh api --method DELETE "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/labels/ready" >/dev/null
    fi
  fi
  post pending 'pushed after ready: re-review, then re-add ready'
  ;;
verdict | judge)
  state=failure
  description='Ready CI did not pass on this head'
  if jq -e '[.["local-proof"].result, .quick.result, .static.result, .counters.result] | all(. == "success")' <<<"${NEEDS:?job results required}" >/dev/null; then
    state=success
    description='local proof, scoped quick checks, static checks and counter gates passed on this head'
  elif [[ "$(jq -r '.["local-proof"].result' <<<"${NEEDS}")" == failure && -n ${LOCAL_PROOF_LINE:-} ]]; then
    # The checker's one sentence is the whole answer: it names the tree and the command to run.
    description="${LOCAL_PROOF_LINE}"
  fi
  printf 'Ready CI: %s — %s\n' "${state}" "${description}" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  if [[ ${mode} == judge ]]; then
    [[ ${state} == success ]]
    exit $?
  fi
  # A job that ended `cancelled` is a superseding push or a re-label cancelling this run, not a failure of this head: say
  # nothing when a newer run of this workflow exists for the same head, as the Full CI verdict does.
  if [[ ${state} == failure ]] && jq -e '[.[].result] | any(. == "cancelled") and (any(. == "failure") | not)' <<<"${NEEDS}" >/dev/null; then
    if [[ -n ${dry} ]]; then
      newer_run=${FY_STATUS_NEWER_RUN:-false}
    else
      newer_run="$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs?head_sha=${HEAD_SHA}&event=pull_request&per_page=100" \
        --jq "any(.workflow_runs[]; .id > ${GITHUB_RUN_ID} and .name == \"${GITHUB_WORKFLOW:-CI}\")")"
    fi
    if [[ ${newer_run} == true ]]; then
      echo "ℹ️ a newer run covers this head; posting no Ready CI verdict from the cancelled one"
      exit 0
    fi
  fi
  post "${state}" "${description}"
  [[ ${state} != failure ]]
  ;;
*) echo "❌ usage: $0 pending|drop|verdict|judge" >&2 && exit 2 ;;
esac
