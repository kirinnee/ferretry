#!/usr/bin/env bash
set -euo pipefail

mode=${1:?pending, verdict, recover or judge required}
state=pending
description='full set not run on this commit: add the full-ci label'
# FY_STATUS_DRY_RUN=1 prints each write instead of making it (scripts/test/ci-sets.ts); PR_LABELS (a JSON array),
# LAST_COMMIT_SUBJECT and FY_STATUS_NEWER_RUN stand in for the lookups there.
dry=${FY_STATUS_DRY_RUN:-}

# Is this head a MERGE-TRAIN head? Head ref `train/*` into rebuild/5.0-after, the label `train`, and a last commit that is the
# cutter's `chore(train): manifest`. Only then does the verdict also post `Train CI`, the status the ruleset on the base requires,
# so a member pull request (even one with a green manual `full-ci` run) can never carry it. Labels and the commit are read fresh
# from GitHub: the event payload may be older than the label the cutter added a moment ago.
train_head() {
  [[ ${HEAD_REF:-} == train/* && ${BASE_REF:-} == rebuild/5.0-after ]] || return 1
  local labels subject
  if [[ -n ${dry} ]]; then
    labels=${PR_LABELS:-[]}
    subject=${LAST_COMMIT_SUBJECT:-}
  else
    labels="$(gh api "repos/${GITHUB_REPOSITORY:?repository required}/issues/${PR_NUMBER:?PR number required}/labels" --jq '[.[].name]')" || return 2
    subject="$(gh api "repos/${GITHUB_REPOSITORY}/commits/${HEAD_SHA:?head SHA required}" --jq '.commit.message | split("\n")[0]')" || return 2
  fi
  # Conditional calls disable errexit inside functions. Validate reads explicitly.
  jq -e 'type == "array"' <<<"${labels}" >/dev/null || return 2
  jq -e 'index("train") != null' <<<"${labels}" >/dev/null && [[ ${subject} == 'chore(train): manifest' ]]
}

post() { # context state description
  if [[ -n ${dry} ]]; then
    printf 'POST %s %s — %s\n' "$1" "$2" "$3"
    return 0
  fi
  gh api --method POST "repos/${GITHUB_REPOSITORY:?repository required}/statuses/${HEAD_SHA:?head SHA required}" \
    -f context="$1" -f state="$2" -f description="$3" \
    -f target_url="${STATUS_TARGET_URL:-${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID:?run id required}}" >/dev/null
}

# The train label can arrive after the opening's verdict. Reuse that exact run;
# never schedule another suite. Waiting also closes the label/verdict lookup race.
recover_train_verdict() {
  local statuses saved target source_run run full_job current_head candidates matched tested_tree
  tested_tree="$(git rev-parse 'HEAD^{tree}')"
  [[ ${tested_tree} =~ ^[0-9a-f]{40}$ ]] || return 2
  for ((attempt = 0; attempt < 48; attempt++)); do
    current_head="$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}" --jq .head.sha)"
    [[ ${current_head} == "${HEAD_SHA}" ]] || return 0
    statuses="$(gh api --paginate --slurp "repos/${GITHUB_REPOSITORY}/commits/${HEAD_SHA}/statuses?per_page=100")"
    # A shared head SHA can carry statuses for another PR or from another actor.
    # Search newest-first for this train's own CI run, never that competing proof.
    candidates="$(jq -c '.[][] | select(.context == "Full CI" and .creator.login == "github-actions[bot]")' <<<"${statuses}")"
    matched=false
    while IFS= read -r saved; do
      [[ -n ${saved} ]] || continue
      target="$(jq -r .target_url <<<"${saved}")"
      source_run=${target#"${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY}/actions/runs/"}
      if [[ ${source_run} =~ ^[0-9]+$ && ${target} == "${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY}/actions/runs/${source_run}" ]]; then
        run="$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${source_run}")"
        # A dispatch, another workflow, or a member PR on the same SHA is not
        # evidence for this train's merge. The run must identify its PR and refs.
        if ! jq -e --arg sha "${HEAD_SHA}" --arg head "${HEAD_REF}" --arg base "${BASE_REF}" --argjson pr "${PR_NUMBER}" '
          .head_sha == $sha and .head_branch == $head and .event == "pull_request" and .path == ".github/workflows/ci.yaml"
          and any(.pull_requests[]; .number == $pr and .head.sha == $sha and .head.ref == $head and .base.ref == $base)
        ' <<<"${run}" >/dev/null; then
          continue
        fi
        matched=true
        full_job="$(gh api --paginate --slurp "repos/${GITHUB_REPOSITORY}/actions/runs/${source_run}/jobs?filter=latest&per_page=100" |
          jq -c '[.[].jobs[] | select(.name == "Full CI")] | first // {}')"
        # If the verdict has not started, its fresh identity read will see this
        # label. Only an already-running verdict can have raced that read; wait
        # for that short job, rather than occupying a runner for the whole suite.
        case "$(jq -r .status <<<"${full_job}")" in
        queued | waiting | pending | null) return 0 ;;
        esac
        if [[ "$(jq -r .status <<<"${full_job}")" == completed ]]; then
          state="$(jq -r .state <<<"${saved}")"
          description="$(jq -r .description <<<"${saved}")"
          if [[ ${state} == success && "$(jq -r .conclusion <<<"${full_job}")" == success ]] ||
            [[ ${state} == failure && "$(jq -r .conclusion <<<"${full_job}")" == failure ]]; then
            if [[ ${description} != *"; tree ${tested_tree}" ]]; then
              echo '❌ infrastructure: Full CI did not test this train merge tree' >&2
              return 2
            fi
            # Recheck identity and head after waiting; post with the ORIGINAL evidence URL.
            train_head || return 2
            current_head="$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}" --jq .head.sha)"
            [[ ${current_head} == "${HEAD_SHA}" ]] || return 0
            STATUS_TARGET_URL=${target} post 'Train CI' "${state}" "${description}"
            return 0
          fi
          echo '❌ infrastructure: finished Full CI job has no matching terminal verdict' >&2
          return 2
        fi
        break
      fi
    done <<<"${candidates}"
    if [[ ${matched} == false ]] && jq -e 'any(.[][]; .context == "Full CI")' <<<"${statuses}" >/dev/null; then
      echo '❌ infrastructure: no Full CI evidence belongs to this train PR and head ref' >&2
      return 2
    fi
    sleep 10
  done
  echo '❌ infrastructure: timed out waiting for the original Full CI verdict' >&2
  return 2
}

case "${mode}" in
pending) ;;
recover) ;;
verdict | judge)
  state=failure
  description='one or more checks in the full set did not succeed'
  # Only the documented optional skips pass: Full CI Pending on a non-PR run, and the darwin smoke under
  # the owner's MACOS_SMOKE=skip switch. The reusable darwin verdict already owns PR advisory policy.
  # The strict-guarantee report (ci.yaml `FY_STRICT_GUARANTEES_BLOCKING`, the workflow env this script inherits) is
  # report-only while the switch is 'false': whatever that job ends as (a failed setup step, the timeout) cannot turn
  # Full CI red. Once the switch is 'true' it must succeed like every other job.
  proof_reused=false
  # The perf tier is REPORT-ONLY on a pull request (scripts/ci/perf-tier.sh): its job shows its result and never
  # counts here, whatever that job ended as. On a push (main) it is blocking like every other job, and a reused proof
  # never covers it: an advisory PR run is no proof of main's perf, so the perf job runs on every push (ci.yaml) and
  # the reused verdict below requires its success. The perf SCOPE job (ci.yaml `perf-scope`) decides, on a free runner, whether
  # a pull request reaches any perf test at all; it is non-blocking and fail-open, so it never counts here: a perf job it
  # skipped is accepted on a pull request exactly like one that ran, and on a push it never skips perf.
  # Proof reuse on main (scripts/ci/proof-reuse.sh): a push whose tree the merged pull request already
  # proved with the whole set. Only a `push` may say so, and it is honoured only with a URL to show for it.
  if [[ ${PROOF_REUSED:-} == true ]]; then
    # Same predicate as every job in ci.yaml: `proved` counts only when the proof job SEALED its decision
    # (`decided`, written by its last step). A job that wrote proved=true and then died is not a proof.
    if [[ ${PROOF_DECIDED:-} == true && ${EVENT_NAME:-} == push && -n ${PROOF_URL:-} ]]; then
      proof_reused=true
    else
      echo "⚠️ PROOF_REUSED=true ignored: only a sealed decision on a push with a proof URL may reuse a proof; judging the jobs" >&2
    fi
  fi
  if [[ ${proof_reused} == true ]]; then
    # Belt and braces: the jobs were skipped on purpose, so a failed or cancelled one is something else. The perf
    # job is the one job that was NOT skipped on purpose: it must have run, and passed (skipped = zero attempts).
    if jq -e '.perf.result == "success" and all(del(.["perf-scope"])[]; .result != "failure" and .result != "cancelled")' <<<"${NEEDS:?job results required}" >/dev/null; then
      state=success
      description="proof reused: this tree already passed the full set in ${PROOF_URL}; perf ran on main and passed"
    else
      description="perf did not pass on main (a reused proof never covers perf), or another job failed"
    fi
  elif jq -e --arg macos "${MACOS_SMOKE:-}" --arg event "${EVENT_NAME:-}" --arg perfblock "${PERF_BLOCKING:-}" '
    . as $needs |
    ["quick", "quick-shards", "static", "counters", "int-shards", "int", "full-gates", "compile", "sit", "smoke"]
      + (if $event == "pull_request" and $perfblock != "true" then [] else ["perf"] end)
      | all(.[]; $needs[.].result == "success")
    and ($needs["full-pending"].result == "success" or
      ($event != "pull_request" and $needs["full-pending"].result == "skipped"))
    and ($needs["smoke-darwin"].result == "success" or
      (($macos | ascii_downcase) == "skip" and $needs["smoke-darwin"].result == "skipped"))
  ' <<<"${NEEDS:?job results required}" >/dev/null; then
    state=success
    description='quick checks and the full set passed on this commit'
  fi
  # The strict count is a STEP of the Integration Tests judge (its outcome is the job output `strict`): only the literal word
  # `success` passes. Empty (the judge never reached the step), skipped, cancelled or failure is red, and when it is the only red
  # thing it says so in its own sentence (short: a status description holds 140 characters, the tested tree included). A count that FAILED says
  # so whatever else is red: it turns the judge red too, so the general sentence would otherwise always win and hide it.
  if [[ ${proof_reused} != true && ${FY_STRICT_GUARANTEES_BLOCKING:-} != false ]]; then
    strict_outcome="$(jq -r '.int.outputs.strict // ""' <<<"${NEEDS:?job results required}")"
    if [[ ${strict_outcome} != success ]]; then
      [[ ${state} != success && ${strict_outcome} != failure ]] || description="the strict count did not pass (outcome: ${strict_outcome:-missing}); it is a step of Integration Tests"
      state=failure
    fi
  fi
  # Both terminal verdicts record the tested tree: late train-label recovery must
  # bind a red verdict to the train merge just as strictly as a green verdict.
  # For a pull request, checkout holds GitHub's merge tree, exactly what every
  # job tested. Main can reuse a green proof; late-label recovery can copy either
  # verdict only when that tree matches. No tree means no reusable evidence.
  if [[ ${EVENT_NAME:-} == pull_request ]]; then
    if tested_tree="$(git rev-parse 'HEAD^{tree}' 2>/dev/null)" && [[ ${tested_tree} =~ ^[0-9a-f]{40}$ ]]; then
      description="${description}; tree ${tested_tree}"
    else
      echo "⚠️ could not read the tested tree; the status carries none and cannot be reused" >&2
    fi
  fi
  printf 'Full CI: %s — %s\n' "${state}" "${description}" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  # Read-only fixture mode, also usable to diagnose a saved needs document.
  if [[ ${mode} == judge ]]; then
    [[ ${state} == success ]]
    exit $?
  fi
  # `Full CI` is the merge gate and belongs to a pull request's own run. A `main` push or a dispatch (even
  # one on a PR branch, which proves the branch alone and not its merge with main) only exits with the
  # verdict: posting it onto the PR head would let a late green dispatch overwrite a red pull_request run.
  if [[ ${EVENT_NAME:-} != pull_request ]]; then
    [[ ${state} != failure ]]
    exit $?
  fi
  ;;
*) echo "❌ usage: $0 pending|verdict|recover|judge" >&2 && exit 2 ;;
esac

# Resolve identity before publishing success: lookup failure is infrastructure.
is_train=false
if train_head; then
  is_train=true
else
  identity_result=$?
  if [[ ${identity_result} != 1 ]]; then
    echo '❌ infrastructure: could not determine train identity; rerun the verdict job' >&2
    exit 2
  fi
fi

if [[ ${mode} == recover ]]; then
  [[ ${is_train} == true ]] || exit 0
  recover_train_verdict
  exit $?
fi

post 'Full CI' "${state}" "${description}"
# `Train CI` beside it, on a merge-train head ONLY: this is the status the ruleset on rebuild/5.0-after requires. A manual
# `full-ci` run on a member posts `Full CI` and nothing else, so a member can never satisfy the ruleset.
if [[ ${is_train} == true ]]; then
  if [[ ${mode} == pending ]]; then
    post 'Train CI' pending 'the full set is running on this train head'
  else
    post 'Train CI' "${state}" "${description}"
  fi
fi

# A failed proof turns the expensive tier off for fix pushes, on a member pull request. A TRAIN head (`train/*`) keeps the
# label whatever happens: the cutter's fix pushes must rerun the full set, never Quick. A job that ended `cancelled` while the PR
# head is still the tested SHA is a timeout or a manual cancel, so it counts as a real failure here; a
# superseding push changes the head and is caught by the current-head check below. A failure caused only
# by skipped jobs does not remove the label. Re-adding `full-ci` on the SAME head cancels this run and
# starts another: that cancellation is no failure, so a cancelled job alone is ignored when a newer run of
# this workflow exists for the same head SHA. A real `failure` always counts.
remove_label=false
if [[ ${mode} == verdict && ${state} == failure && ${EVENT_NAME:-} == pull_request && ! (${HEAD_REF:-} == train/* && ${BASE_REF:-} == rebuild/5.0-after) ]]; then
  if jq -e 'del(.proof, .perf, .["perf-scope"]) | any(.[]; .result == "failure")' <<<"${NEEDS}" >/dev/null; then
    remove_label=true
  elif jq -e 'del(.proof, .perf, .["perf-scope"]) | any(.[]; .result == "cancelled")' <<<"${NEEDS}" >/dev/null; then
    if [[ -n ${dry} ]]; then
      newer_run=${FY_STATUS_NEWER_RUN:-false}
    else
      newer_run="$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs?head_sha=${HEAD_SHA}&event=pull_request&per_page=100" \
        --jq "any(.workflow_runs[]; .id > ${GITHUB_RUN_ID} and .name == \"${GITHUB_WORKFLOW:-CI}\")")"
    fi
    [[ ${newer_run} == true ]] || remove_label=true
  fi
fi
if [[ ${remove_label} == true && -n ${dry} ]]; then
  echo "REMOVE label full-ci"
elif [[ ${remove_label} == true ]]; then
  current_head="$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER:?PR number required}" --jq .head.sha)"
  if [[ ${current_head} == "${HEAD_SHA}" ]]; then
    # Read labels first: deleting an already absent label is a 404, not another failed gate.
    if [[ "$(gh api "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/labels" --jq 'any(.[]; .name == "full-ci")')" == true ]]; then
      gh api --method DELETE "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/labels/full-ci" >/dev/null
      echo "📝 Removed full-ci after a failed full set; fix pushes run Quick until relabeled"
    fi
  fi
fi
[[ ${state} != failure ]]
