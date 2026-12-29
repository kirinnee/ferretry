#!/usr/bin/env bash
set -euo pipefail

# Proof reuse on `rebuild/5.0-after` (docs/standards/ci-cd, "Proof reuse on the base branch"; docs/standards/ci-cd/merge-train.md).
#
# The base lands a pull request only as a merge train: a `train/<n>` branch whose pull_request run executed the whole set
# (Quick, Static, integration, compile, SIT, smoke, perf) and posted `Full CI` = success on the train head with the TREE it
# tested in the description (scripts/ci/full-status.sh). One train is open at a time and the base does not move under it, so
# the merge commit that lands has the SAME tree. Running int-after's integration set on that tree again proves nothing new.
# This script decides, for the push run, whether that is the case. Same shape as scripts/ci/proof-reuse.sh (main), and the
# same rule: any doubt = the set runs.
#
# It FAILS CLOSED: proved=true only when every check below holds; any doubt (an API error, a missing field, a mismatch, a
# malformed value) prints why and writes proved=false. It exits 0 on a decision either way; a crash leaves the outputs unset,
# which int-after.yaml reads as "not proved" (the gate then applies its 2 h window as before).
#
#   a. the event is a push to refs/heads/rebuild/5.0-after;
#   b. T = the tree of this push's commit;
#   c. the commit is the merge commit of exactly one pull request merged into the base, from a branch of THIS repository
#      named `train/...`, with exactly two parents and that PR's head as its second parent; H = its head SHA;
#   d. the newest `Full CI` status on H is success, from github-actions[bot], and its description names tree T;
#   e. the `Full CI` status points at a run of THIS repository of .github/workflows/ci.yaml, event pull_request, on head H,
#      whose conclusion is success and whose source repository and train ref match the landed root. Its PR
#      associations must identify that root PR, head and base. If GitHub cleared them after merge, the successful
#      Full CI job's runner-emitted verdict environment must establish that same event identity.
#
# Inputs (GitHub's own names): GITHUB_EVENT_NAME GITHUB_REF GITHUB_SHA GITHUB_REPOSITORY GITHUB_SERVER_URL GITHUB_OUTPUT
# GITHUB_STEP_SUMMARY, and GH_TOKEN for `gh`. Outputs: proved=true|false and proof=<run url>.

event=${GITHUB_EVENT_NAME:-}
ref=${GITHUB_REF:-}
sha=${GITHUB_SHA:-}
repo=${GITHUB_REPOSITORY:-}
server=${GITHUB_SERVER_URL:-https://github.com}
summary=${GITHUB_STEP_SUMMARY:-/dev/null}
output=${GITHUB_OUTPUT:-/dev/null}
base=rebuild/5.0-after

say() { printf '%s\n' "$*" | tee -a "${summary}"; }

# no <reason>: the one way out that is not a yes.
no() {
  say "Train proof reuse: NO - $1. The integration gate applies its window as before."
  printf 'proved=false\nproof=\n' >>"${output}"
  exit 0
}

hex40='^[0-9a-f]{40}$'

# a. Only the push to the base is ever a candidate.
if [[ ${event} != push || ${ref} != "refs/heads/${base}" ]]; then
  no "this is ${event:-an unknown event} on ${ref:-an unknown ref}, not a push to refs/heads/${base}"
fi
say "- a. push to refs/heads/${base}: ok"

[[ ${repo} =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || no "GITHUB_REPOSITORY '${repo}' is not owner/name"
[[ ${sha} =~ ${hex40} ]] || no "GITHUB_SHA '${sha}' is not a 40-hex commit"

# b. The tree this push is about to prove.
tree="$(git rev-parse "${sha}^{tree}" 2>/dev/null)" || no "cannot read the tree of ${sha}"
[[ ${tree} =~ ${hex40} ]] || no "the tree of ${sha} ('${tree}') is not a 40-hex object"
say "- b. tree of ${sha}: ${tree}"

# c. The merged train. Exactly one pull request merged into the base names this commit as ITS merge commit, and it is a
# train branch of this repository. Associated member PRs whose heads merely contain this commit are not its landing.
pulls="$(gh api "repos/${repo}/commits/${sha}/pulls")" || no "API error listing the pull requests of ${sha}"
merged="$(jq -c --arg base "${base}" --arg sha "${sha}" '[.[] | select(.merged_at != null and .base.ref == $base and .merge_commit_sha == $sha)]' <<<"${pulls}" 2>/dev/null)" ||
  no "the pull requests of ${sha} could not be read"
count="$(jq 'length' <<<"${merged}")"
[[ ${count} == 1 ]] || no "${sha} belongs to ${count} pull requests merged into ${base}, not exactly one"
number="$(jq -r '.[0].number // empty' <<<"${merged}")"
head="$(jq -r '.[0].head.sha // empty' <<<"${merged}")"
head_ref="$(jq -r '.[0].head.ref // empty' <<<"${merged}")"
head_repo="$(jq -r '.[0].head.repo.full_name // empty' <<<"${merged}")"
merge_sha="$(jq -r '.[0].merge_commit_sha // empty' <<<"${merged}")"
[[ ${number} =~ ^[0-9]+$ ]] || no "the merged pull request has no number"
[[ ${head} =~ ${hex40} ]] || no "pull request #${number} has no 40-hex head SHA ('${head}')"
[[ ${head_ref} == train/* ]] || no "pull request #${number} is from '${head_ref}', not a train/<n> branch"
[[ ${head_repo} == "${repo}" ]] || no "pull request #${number} head is in '${head_repo}', not ${repo}"
[[ ${merge_sha} == "${sha}" ]] || no "${sha} is not the merge commit of pull request #${number} ('${merge_sha}')"
# GitHub also sets merge_commit_sha for squash/rebase landings. Read the raw commit: unlike rev-list/show's parent
# formatting, cat-file preserves the parents at a shallow checkout boundary (the gate uses checkout's default depth).
commit="$(git cat-file -p "${sha}" 2>/dev/null)" || no "cannot read the parents of ${sha}"
mapfile -t parents < <(sed -n '1,/^$/s/^parent //p' <<<"${commit}")
[[ ${#parents[@]} == 2 ]] || no "${sha} has ${#parents[@]} parents, not exactly two (squash/rebase is not a train merge)"
[[ ${parents[0]} =~ ${hex40} && ${parents[1]} =~ ${hex40} ]] || no "${sha} has malformed parent SHAs"
[[ ${parents[1]} == "${head}" ]] || no "${sha} second parent '${parents[1]}' is not train head ${head}"
say "- c. train pull request #${number} (${head_ref}) merged into ${base} at ${sha}, head ${head}: ok"

# d. The newest Full CI status on that head. `id` only grows, so the newest is the greatest id whatever order the API lists in.
# Tree-train roots do not post Train CI: the same-tree Full CI and its successful run are the proof.
statuses="$(gh api "repos/${repo}/commits/${head}/statuses?per_page=100")" || no "API error listing the statuses of ${head}"
status="$(jq -c '[.[] | select(.context == "Full CI")] | if length == 0 then empty else max_by(.id) end' <<<"${statuses}" 2>/dev/null)" ||
  no "the statuses of ${head} could not be read"
[[ -n ${status} ]] || no "${head} has no Full CI status"
state="$(jq -r '.state // empty' <<<"${status}")"
creator="$(jq -r '.creator.login // empty' <<<"${status}")"
description="$(jq -r '.description // empty' <<<"${status}")"
target="$(jq -r '.target_url // empty' <<<"${status}")"
[[ ${state} == success ]] || no "the newest Full CI status on ${head} is '${state}', not success"
[[ ${creator} == 'github-actions[bot]' ]] || no "the newest Full CI status on ${head} was posted by '${creator}', not github-actions[bot]"
proved_tree=''
if [[ ${description} =~ \;\ tree\ ([0-9a-f]{40})$ ]]; then
  proved_tree=${BASH_REMATCH[1]}
fi
[[ -n ${proved_tree} ]] || no "the Full CI status on ${head} names no tested tree ('${description}')"
[[ ${proved_tree} == "${tree}" ]] || no "the train tested tree ${proved_tree} but this push is tree ${tree}"
say "- d. newest Full CI on ${head} is success from github-actions[bot] and names tree ${tree}: ok"

# e. That status must be this repository's own pull_request run of ci.yaml on that head, and it must have passed: a status is
# only a claim, the run is the evidence.
run_prefix="${server}/${repo}/actions/runs/"
[[ ${target} == "${run_prefix}"* ]] || no "the Full CI status target '${target}' is not a run of ${repo}"
run_id=${target#"${run_prefix}"}
[[ ${run_id} =~ ^[0-9]+$ ]] || no "the Full CI status target '${target}' is not a plain run URL"
run="$(gh api "repos/${repo}/actions/runs/${run_id}")" || no "API error reading run ${run_id}"
run_ok="$(jq -r --arg head "${head}" '
  .path == ".github/workflows/ci.yaml" and .event == "pull_request" and .head_sha == $head and .conclusion == "success"
' <<<"${run}" 2>/dev/null)" || no "run ${run_id} could not be read"
if [[ ${run_ok} != true ]]; then
  got="$(jq -r '"path=\(.path) event=\(.event) head_sha=\(.head_sha) conclusion=\(.conclusion)"' <<<"${run}" 2>/dev/null || echo unreadable)"
  no "run ${run_id} is not a successful pull_request run of .github/workflows/ci.yaml on ${head} (${got})"
fi
# Like full-status.sh's shared-head recovery, require the run's own train ref and PR identity. GitHub can empty
# pull_requests after merge (the historical train 15 run does this). The surviving repo, ref, SHA and tested tree
# cannot establish the event's PR or base: a green run before a retarget can match them all.
identity_ok="$(jq -r --arg head "${head}" --arg head_ref "${head_ref}" --arg repo "${repo}" \
  --arg base "${base}" --argjson pr "${number}" '
  .head_branch == $head_ref and .head_repository.full_name == $repo
  and (.pull_requests | type == "array" and (length == 0 or any(.[];
    .number == $pr and .head.sha == $head and .head.ref == $head_ref and .base.ref == $base)))
' <<<"${run}" 2>/dev/null)" || no "run ${run_id} identity could not be read"
[[ ${identity_ok} == true ]] || no "run ${run_id} does not belong to landed train PR #${number} (${head_ref}) in ${repo}"

if jq -e '.pull_requests | length == 0' <<<"${run}" >/dev/null; then
  # Historical train 15 has no associations left. The verdict step's env (ci.yaml) records the event's PR number
  # and base, unlike a fresh PR lookup which would only show its base AFTER a retarget. Read it only from the
  # successful Full CI job of the exact run cited by the bot status, never from another job or another run.
  jobs="$(gh api "repos/${repo}/actions/runs/${run_id}/jobs?filter=latest&per_page=100" --paginate --slurp)" ||
    no "API error reading the Full CI job identity of run ${run_id}"
  job_id="$(jq -er --argjson run "${run_id}" '
    [.[].jobs[] | select(.name == "Full CI")] |
    if length == 1 and .[0].run_id == $run and .[0].conclusion == "success"
      and ([.[0].steps[] | select(.name == "Judge the full set on this exact head" and .conclusion == "success")] | length == 1)
    then .[0].id else empty end
  ' <<<"${jobs}" 2>/dev/null)" || no "run ${run_id} has no unique successful Full CI verdict job identity"
  [[ ${job_id} =~ ^[0-9]+$ ]] || no "run ${run_id} has a malformed Full CI job identity"
  # gh requires this flag for runner colour escapes. The bytes stay captured here; they are never printed to a terminal.
  job_log="$(gh api "repos/${repo}/actions/jobs/${job_id}/logs" --allow-escape-sequences)" ||
    no "API error reading Full CI job ${job_id} identity"
  # Only the runner's closed setup group for THIS verdict command counts. Env-like script output later in the
  # log is not evidence. Require one env block and each field exactly once; reject duplicates, missing fields or conflicts.
  identity_ok="$(awk -v pr="${number}" -v base="${base}" -v head="${head}" -v ref="${head_ref}" '
    {
      gsub(/\033\[[0-?]*[ -/]*[@-~]/, "")
      sub(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z /, "")
      sub(/\r$/, "")
    }
    $0 == "##[group]Run ./scripts/ci/full-status.sh verdict" { groups++; setup = 1; env = 0; next }
    setup && $0 == "##[endgroup]" { closed++; setup = 0; next }
    setup && $0 ~ /^ *env:$/ { env_blocks++; env = 1; next }
    setup && env && $0 ~ /^  (PR_NUMBER|BASE_REF|HEAD_REF|HEAD_SHA|EVENT_NAME): / {
      key = $0; sub(/^  /, "", key); sub(/:.*/, "", key)
      value = $0; sub(/^  [A-Z_]+: /, "", value)
      count[key]++; values[key] = value
    }
    END {
      ok = (groups == 1 && closed == 1 && env_blocks == 1 && !setup \
        && count["PR_NUMBER"] == 1 && "@" values["PR_NUMBER"] == "@" pr \
        && count["BASE_REF"] == 1 && "@" values["BASE_REF"] == "@" base \
        && count["HEAD_REF"] == 1 && "@" values["HEAD_REF"] == "@" ref \
        && count["HEAD_SHA"] == 1 && "@" values["HEAD_SHA"] == "@" head \
        && count["EVENT_NAME"] == 1 && values["EVENT_NAME"] == "pull_request")
      print ok ? "true" : "false"
    }
  ' <<<"${job_log}")" || no "run ${run_id} verdict environment identity could not be read"
  [[ ${identity_ok} == true ]] || no "run ${run_id} does not belong to landed train PR #${number} (${head_ref}) in ${repo}"
fi
say "- e. ${target} is a successful pull_request run of ci.yaml on ${head} for train PR #${number} (${head_ref}): ok"

say "Train proof reuse: YES - tree ${tree} passed the full set in ${target} (train PR #${number} head ${head}); the integration set is skipped"
printf 'proved=true\nproof=%s\n' "${target}" >>"${output}"
