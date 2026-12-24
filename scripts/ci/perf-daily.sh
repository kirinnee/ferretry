#!/usr/bin/env bash
set -euo pipefail

# The three decisions of perf-daily.yaml (the speed checks, once a day on `rebuild/5.0-after`), kept out of the workflow
# (docs/standards/ci-cd: a workflow step is a one-liner, the logic is a script). Plain bash, jq and gh: every job that
# calls it runs on a stock GitHub runner with no Nix, and `watch` runs on any computer that has a clone (no GNU-only `date`).
#
# WHY THIS EXISTS. The speed checks sat in int-after.yaml and ran red for days unseen: a landing proved by a train skips them, the
# dispatched nights were cancelled at their cap, and nobody took a cancel for red. Now they are a workflow of their own: a push
# measures at most once a day, RED IS RED, and an UNFINISHED run (cancelled, timed out, a part missing or broken) is red too. One issue.
#
#   perf-daily.sh gate
#       A `push` measures UNLESS another run of this workflow on this branch STARTED in the last 24 h (FY_PERF_DAILY_HOURS) and
#       is still going or FINISHED measuring (every part of the matrix measured: ended `success`, or `failure` in its perf step).
#       A red FINISHED run holds the day on purpose: a `workflow_dispatch` (always measures) is what proves a fix. A run that never
#       measured (a skipped push), a cancelled one, a timed-out one, one with a part missing and one with a part that broke before it
#       measured hold NOTHING. A gate that cannot ask GitHub measures. A skipped push says "measured by run <id> (started <time>)" and
#       is green. Writes `run=true|false` and, when it skips, `covered_by` and `covered_at` to $GITHUB_OUTPUT.
#
#   perf-daily.sh verdict <dir> <gate-result> <gate-run> <speed-result> [<covered-by> [<covered-at>]]
#       <dir> holds the downloaded `perf-results-<part>` artifacts (one folder each). The gate not succeeding is RED, except on a
#       push that another run already covers: the gate's own search is made again and "measured by run <id>" is green (a fault in a
#       gate must not outvote a green day). The gate saying no (run=false) is nothing to judge: green, no issue touched. Otherwise the
#       speed result decides: `success` is green and closes EVERY open issue of that title; `failure` and anything else are red, and the
#       headline says which: "a measurement is over its budget" (a part named a file), "a part broke before it measured" (a part failed
#       and named no file) and/or "the run did not finish" (cancelled, timed out, skipped though the gate said run, a part missing).
#       Red opens or comments on ONE issue "Daily speed check red" (label `speed-red`, assigned to FY_PERF_DAILY_OWNER) with the
#       failing files and their numbers, the parts that failed and named no file, and the parts that did not finish. Each of the issue
#       calls is tried three times (FY_PERF_DAILY_RETRY_SECONDS apart), and a create looks at the open issues again first.
#       EXCEPTION, a SUPERSEDED push: the gate's concurrency group keeps one waiting job, so of three quick landings the middle one's gate ends
#       `cancelled`. With a NEWER run of this workflow on this branch that is no red day: "superseded by run <id>", exit 0, no issue touched.
#       A cancelled gate with no newer run, or a GitHub that cannot be asked, stays red.
#       THE ISSUE IS THE BRANCH'S: a run on any branch but rebuild/5.0-after (FY_PERF_DAILY_BRANCH) only prints what it would have done,
#       unless FY_PERF_DAILY_ISSUE_TITLE is set (a probe names its own issue). The exit code is the same either way: 1 on red.
#
#   perf-daily.sh watch
#       For a timer on a computer outside GitHub: reads GitHub only, writes nothing, prints ONE line per bad state and NOTHING
#       when all is well. Exit 0 either way; exit 1 with one stderr line when GitHub cannot be asked.
#         red <run id> <run url> <first failing files | "did not finish">    the newest measured run did not end green
#         silent <hours> h                                                     a push came after the last measuring run's day (its start
#                                                                              + 24 h) and no run FINISHED measuring in the last 36 h; where
#                                                                              none ever finished: a push in the last 24 h. Quiet while a
#                                                                              run that started under 1 h ago is still going.
#       Any clone will do: git show origin/rebuild/5.0-after:scripts/ci/perf-daily.sh | bash -s watch
#       FY_PERF_DAILY_REPO (default: `gh repo view`), FY_PERF_DAILY_BRANCH (default: rebuild/5.0-after) and FY_PERF_DAILY_WORKFLOW
#       fix what it reads. NOTHING RUNS IT YET.
#
# What a run's measuring is, from GitHub (`run_state`): the workflow's `speed` job is a matrix of jobs named `Speed Tests (<i>/<n>)`. A part
# MEASURED when it ended `success`, or `failure` with its step "Run the perf tier" failed; a part that failed anywhere else (checkout, Nix, the
# runner) is `broke`: it measured nothing a verdict can stand on.
#   active          the gate or a part has not ended, or the gate has and GitHub does not list the parts yet: the run is still going
#   measured-green  all n parts measured and ended `success`
#   measured-red    all n parts measured and at least one is `failure`
#   unfinished      a part was cancelled, timed out, broke or is missing
#   none            no part ran (the gate skipped the push, or the run never got that far)

default_branch="rebuild/5.0-after"
issue_title="${FY_PERF_DAILY_ISSUE_TITLE:-Daily speed check red}"
issue_label="speed-red"
issue_branch="${FY_PERF_DAILY_BRANCH:-${default_branch}}"
workflow="${FY_PERF_DAILY_WORKFLOW:-perf-daily.yaml}"
retry_seconds="${FY_PERF_DAILY_RETRY_SECONDS:-5}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
run_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-unknown}/actions/runs/${GITHUB_RUN_ID:-0}"

# jq definitions for the readers of a run's jobs. `ended` is what a Speed part ended as: `failure` stays `failure` only when the step
# "Run the perf tier" failed, else it is `broke`; anything else is its conclusion, or `active` while it has none.
parts_jq='
def perf_step: [.steps[]? | select(.name | startswith("Run the perf tier")) | .conclusion] | first;
def ended: if .conclusion == "failure" and perf_step != "failure" then "broke" else (.conclusion // "active") end;
def speed_parts: [.jobs[] | select(.name | startswith("Speed Tests"))];
def wanted: ([speed_parts[] | .name | capture("\\([0-9]+/(?<n>[0-9]+)\\)")? | .n | tonumber] | max // 0);
'

emit_output() {
  [[ -n ${GITHUB_OUTPUT:-} ]] && printf '%s\n' "$1" >>"${GITHUB_OUTPUT}"
  return 0
}

# Times come from jq, never GNU `date -d`: this script also runs on a Mac.
iso_ago() { jq -nr --argjson hours "$1" 'now - ($hours * 3600) | floor | todate'; }
iso_at() { jq -nr --argjson seconds "$1" '$seconds | floor | todate'; }

# Run a command up to three times, FY_PERF_DAILY_RETRY_SECONDS apart; its output is what it printed.
retry() {
  local try
  for try in 1 2 3; do
    if "$@"; then return 0; fi
    if [[ ${try} -lt 3 ]]; then sleep "${retry_seconds}"; fi
  done
  return 1
}

# One run's state (see above) from the jobs of the run `$2` of repository `$1`. Fails when GitHub cannot be asked.
run_state() {
  # shellcheck disable=SC2016 # the jq program is single-quoted on purpose: $gate, $parts and the rest are jq variables
  gh api "repos/$1/actions/runs/$2/jobs?per_page=100" --jq "${parts_jq}"'
    ([.jobs[] | select(.name == "Gate")] | first) as $gate
    | [speed_parts[] | ended] as $parts
    | wanted as $want
    | ($parts | map(select(. != "skipped")) | length) as $ran
    | ([.jobs[] | select(.name == "Verdict") | .conclusion] | first) as $judged
    | if $gate != null and $gate.conclusion == null then "active"
      elif $gate != null and $gate.conclusion == "success" and ($parts | length) == 0 and $judged == null then "active"
      elif $ran == 0 then "none"
      elif ($parts | map(select(. == "active")) | length) > 0 then "active"
      elif ($parts | length) < $want then "unfinished"
      elif ($parts | map(select(. != "success")) | length) == 0 then "measured-green"
      elif ($parts | map(select(. != "success" and . != "failure")) | length) == 0 then "measured-red"
      else "unfinished" end'
}

# A run that holds the day: still going, or finished measuring (green or red).
holds_the_day() {
  [[ $1 == "active" || $1 == "measured-green" || $1 == "measured-red" ]]
}

# The newest run of this workflow on branch `$3`, started in the last `$4` hours, other than run `$2` of repository `$1`, that holds the
# day: prints `<id> <started> <state>`. Returns 0 when there is one, 1 when there is none, 2 when GitHub cannot be asked.
holding_run() {
  local repo=$1 current=$2 branch=$3 hours=$4 cutoff runs id started state
  cutoff="$(iso_ago "${hours}")"
  runs="$(gh api "repos/${repo}/actions/workflows/${workflow}/runs?branch=${branch}&per_page=100" \
    --jq "[.workflow_runs[] | select(.id != ${current}) | select(.run_started_at >= \"${cutoff}\") | \"\(.id) \(.run_started_at)\"] | .[]")" || return 2
  while read -r id started; do
    [[ -n ${id} ]] || continue
    state="$(run_state "${repo}" "${id}")" || return 2
    if holds_the_day "${state}"; then
      echo "${id} ${started} ${state}"
      return 0
    fi
  done <<<"${runs}"
  return 1
}

# What a holding run is doing, for a sentence.
holder_phrase() {
  case $1 in
  active) echo "is still going" ;;
  measured-green) echo "finished measuring, green" ;;
  *) echo "finished measuring, RED (a dispatch proves a fix)" ;;
  esac
}

gate() {
  local event="${GITHUB_EVENT_NAME:-}" hours="${FY_PERF_DAILY_HOURS:-24}" branch="${GITHUB_REF_NAME:-}"
  local repo="${GITHUB_REPOSITORY:-}" current="${GITHUB_RUN_ID:-0}"
  # Only a push is gated: a dispatch always measures (it is how a fix is proved), as does any other event.
  if [[ ${event} != "push" ]]; then
    echo "📝 gate: ${event:-an unknown event} always measures" | tee -a "${summary}"
    emit_output "run=true"
    return 0
  fi
  local holder status=0 id started state
  holder="$(holding_run "${repo}" "${current}" "${branch}" "${hours}")" || status=$?
  if [[ ${status} -eq 2 ]]; then
    echo "⚠️ gate: could not ask GitHub about the earlier runs of ${workflow}; measuring rather than skipping a push" | tee -a "${summary}"
    emit_output "run=true"
    return 0
  fi
  if [[ ${status} -eq 0 ]]; then
    read -r id started state <<<"${holder}"
    echo "📝 gate: measured by run ${id} (started ${started}): it $(holder_phrase "${state}"); this push is skipped" | tee -a "${summary}"
    emit_output "run=false"
    emit_output "covered_by=${id}"
    emit_output "covered_at=${started}"
    return 0
  fi
  echo "📝 gate: no run of ${workflow} on ${branch} is going or finished measuring in the last ${hours} h; measuring" | tee -a "${summary}"
  emit_output "run=true"
}

# The files `perf-failed:` lines of every part's summary.md name (perf-tier.sh writes one per part that had a file fail twice).
failed_files() {
  local dir=$1
  cat "${dir}"/*/summary.md 2>/dev/null | sed -n 's/^perf-failed: //p' | tr ' ' '\n' | sed '/^$/d' | sort -u || true
}

# The jobs of THIS run as JSON, or nothing when GitHub cannot be asked (the speed result alone then says what it can).
this_run_jobs() {
  [[ -n ${GITHUB_REPOSITORY:-} && -n ${GITHUB_RUN_ID:-} ]] || return 0
  gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?per_page=100" 2>/dev/null || true
}

# The parts of THIS run (jobs JSON in `$1`) that did not measure or end, one `name: what` per line: cancelled, timed out, still going,
# broke before the perf tier, or missing.
unfinished_parts() {
  # shellcheck disable=SC2016 # the jq program is single-quoted on purpose: $want, $bad and $done are jq variables
  jq -r "${parts_jq}"'
    wanted as $want
    | [speed_parts[] | select(ended | . != "success" and . != "failure" and . != "skipped")
        | if ended == "broke" then "\(.name): failed before it measured (checkout, setup or the runner, not a budget)"
          else "\(.name): \(.conclusion // "still going")" end] as $bad
    | ([speed_parts[] | select(ended == "success" or ended == "failure")] | length) as $done
    | $bad[], (if $want > 0 and ($bad | length) == 0 and $done < $want then "\($want - $done) of \($want) parts are missing" else empty end)' \
    <<<"$1" 2>/dev/null || true
}

# The parts of THIS run (jobs JSON in `$2`) that measured and failed, yet have no `perf-failed:` line in their `perf-results-<part>/summary.md`
# under `$1` (a crash before the summary, an artifact that did not upload): `name: failed and named no file`, one per line.
unnamed_parts() {
  local dir=$1 number name
  while IFS=$'\t' read -r number name; do
    [[ -n ${number} ]] || continue
    grep -qs '^perf-failed: ' "${dir}/perf-results-${number}/summary.md" || echo "${name}: failed and named no file"
  done < <(jq -r "${parts_jq}"'speed_parts[] | select(ended == "failure") | "\(.name | capture("\\((?<i>[0-9]+)/").i)\t\(.name)"' <<<"$2" 2>/dev/null || true)
}

# The id of a NEWER run of this workflow on this branch than this one (run ids grow with creation), or nothing. Fails when GitHub cannot be asked.
newer_run() {
  gh api "repos/${GITHUB_REPOSITORY:-}/actions/workflows/${workflow}/runs?branch=${GITHUB_REF_NAME:-}&per_page=100" \
    --jq "[.workflow_runs[] | select(.id > ${GITHUB_RUN_ID:-0}) | .id] | max // empty"
}

# A gate that did not succeed on a push is red unless another run already holds the day (the gate's own search): then that run decides.
covered_by_a_run() {
  local holder id started state
  [[ ${GITHUB_EVENT_NAME:-} == "push" ]] || return 1
  holder="$(holding_run "${GITHUB_REPOSITORY:-}" "${GITHUB_RUN_ID:-0}" "${GITHUB_REF_NAME:-}" "${FY_PERF_DAILY_HOURS:-24}")" || return 1
  read -r id started state <<<"${holder}"
  echo "✅ the gate did not succeed, but the day is measured by run ${id} (started ${started}): it $(holder_phrase "${state}"); nothing to judge here, no issue opened or closed" | tee -a "${summary}"
}

# The headline of a run whose speed result is `failure`, from what the parts said: `$1` the files named, `$2` the parts that failed and
# named no file, `$3` the parts that did not finish. Each fact that is true is said.
failure_headline() {
  local said=() broke=false open=false
  if [[ -n $3 ]] && grep -q 'failed before it measured' <<<"$3"; then broke=true; fi
  if [[ -n $3 ]] && grep -qv 'failed before it measured' <<<"$3"; then open=true; fi
  if [[ -n $1 ]]; then said+=("a measurement is over its budget"); fi
  if [[ -n $2 || ${broke} == true ]]; then said+=("a part broke before it measured"); fi
  if [[ ${open} == true ]]; then said+=("the run did not finish"); fi
  if [[ ${#said[@]} -eq 0 ]]; then
    echo "a speed part failed and nothing says which"
    return 0
  fi
  local headline="${said[0]}" item
  for item in "${said[@]:1}"; do headline="${headline}, and ${item}"; done
  echo "${headline}"
}

verdict() {
  local dir=${1:?usage: $0 verdict <dir> <gate-result> <gate-run> <speed-result> [<covered-by> [<covered-at>]]}
  local gate_result=${2:?usage: $0 verdict <dir> <gate-result> <gate-run> <speed-result>} gate_run=${3-} speed_result=${4-}
  local covered_by=${5:-} covered_at=${6:-}
  local report="${dir}/report.md" headline="" measured_failure=false
  mkdir -p "${dir}"
  # A push whose WAITING gate a newer push replaced is not a day: that newer run decides.
  if [[ ${gate_result} == "cancelled" && ${GITHUB_EVENT_NAME:-} == "push" ]]; then
    local newer
    if newer="$(newer_run)" && [[ -n ${newer} ]]; then
      echo "📝 superseded by run ${newer}: this push's gate was cancelled by a newer push, which decides; nothing to judge, no issue opened or closed" | tee -a "${summary}"
      return 0
    fi
  fi
  # The gate not succeeding means nothing was decided here: RED, never "skipped" - unless another run holds the day.
  if [[ ${gate_result} != "success" ]]; then
    if covered_by_a_run; then return 0; fi
    headline="the gate did not succeed (${gate_result}): the speed check did not run for ${GITHUB_SHA:-this commit}"
  # The gate said no: another run measured (or is measuring) today. Nothing to judge, no issue opened, commented on or closed.
  elif [[ ${gate_run} == "false" ]]; then
    echo "✅ measured by run ${covered_by:-<unnamed>}${covered_at:+ (started ${covered_at})}: nothing to judge here, no issue opened or closed" | tee -a "${summary}"
    return 0
  elif [[ ${gate_run} != "true" ]]; then
    headline="the gate said '${gate_run}', neither run nor skip: the speed check did not run for ${GITHUB_SHA:-this commit}"
  elif [[ ${speed_result} == "success" ]]; then
    echo "✅ the speed check is green: ${run_url}" | tee -a "${summary}"
    settle_issue green ""
    return 0
  elif [[ ${speed_result} == "failure" ]]; then
    measured_failure=true
  elif [[ ${speed_result} == "skipped" ]]; then
    headline="the run did not finish: the speed parts were skipped though the gate said run"
  else
    headline="the run did not finish (the speed parts ended ${speed_result:-with no result})"
  fi

  local jobs over unnamed unfinished
  jobs="$(this_run_jobs)"
  over="$(failed_files "${dir}")"
  unnamed="$(unnamed_parts "${dir}" "${jobs}")"
  unfinished="$(unfinished_parts "${jobs}")"
  [[ ${measured_failure} == false ]] || headline="$(failure_headline "${over}" "${unnamed}" "${unfinished}")"
  {
    echo "# Daily speed check red: ${run_url}"
    echo
    echo "**${headline}.** Commit \`${GITHUB_SHA:-unknown}\`, branch \`${GITHUB_REF_NAME:-unknown}\`, event \`${GITHUB_EVENT_NAME:-unknown}\`; the speed result was \`${speed_result:-none}\`."
    echo
    if [[ -n ${over} ]]; then
      echo "## Over budget twice (failed, and failed again on the re-run)"
      echo
      awk '{ print "- `" $0 "`" }' <<<"${over}"
      echo
    fi
    if [[ -n ${unnamed} ]]; then
      echo "## Failed, and named no file"
      echo
      awk '{ print "- " $0 }' <<<"${unnamed}"
      echo
    fi
    if [[ -n ${unfinished} ]]; then
      echo "## Did not finish"
      echo
      awk '{ print "- " $0 }' <<<"${unfinished}"
      echo
    fi
    if [[ ${speed_result} == "failure" && -z ${over} && -z ${unnamed} && -z ${unfinished} ]]; then
      echo "No failing file was named: the \`perf-results-<part>\` artifacts of the run hold each part's reports."
      echo
    fi
    # Each failing part's own summary: the files, both attempts' times and the \`(fail)\`, Expected and Received lines.
    local part
    for part in "${dir}"/*/summary.md; do
      [[ -s ${part} ]] || continue
      grep -q '^perf-failed: ' "${part}" || continue
      echo "## $(basename "$(dirname "${part}")")"
      echo
      echo '```'
      cat "${part}"
      echo '```'
      echo
    done
  } >"${report}"
  cat "${report}" >>"${summary}"
  echo "❌ the speed check is RED: ${headline} (${run_url})" >&2
  settle_issue red "${report}"
  return 1
}

# The issue is the branch's own: only a run on the base branch, or one given its own title (a probe), may touch it.
touches_issue() {
  [[ -n ${FY_PERF_DAILY_ISSUE_TITLE:-} || ${GITHUB_REF_NAME:-} == "${issue_branch}" ]]
}

# The numbers of the open issues titled exactly `${issue_title}`, one per line (nothing when there is none). Fails when GitHub cannot be asked.
open_issues() {
  # shellcheck disable=SC2016 # the jq program is single-quoted on purpose: $title is a jq variable
  gh issue list --state open --label "${issue_label}" --limit 100 --json number,title |
    jq -r --arg title "${issue_title}" '.[] | select(.title == $title) | .number'
}

# One open issue carries the red days. Red: comment on it, or open it. Green: close every open one. Every `gh` here uses the job's GITHUB_TOKEN
# (GH_TOKEN) and `issues: write` on the verdict job only, and is tried three times. An issue that cannot be written is said so and never
# changes the verdict: the run is red (or green) as judged.
settle_issue() {
  local state=$1 report=$2 numbers number
  if ! touches_issue; then
    echo "📝 branch ${GITHUB_REF_NAME:-unknown} is not ${issue_branch} and FY_PERF_DAILY_ISSUE_TITLE is not set: no issue opened, commented on or closed" | tee -a "${summary}"
    return 0
  fi
  if ! numbers="$(retry open_issues)"; then
    echo "⚠️ could not list the open issues (GitHub did not answer three times): the issue \"${issue_title}\" was not settled (the day was judged ${state})" | tee -a "${summary}" >&2
    return 0
  fi
  if [[ ${state} == "green" ]]; then
    while read -r number; do
      [[ -n ${number} ]] || continue
      if retry gh issue close "${number}" --comment "Green again: ${run_url}"; then
        echo "📝 closed issue #${number}"
      else
        echo "⚠️ could not close issue #${number} (GitHub did not answer three times)" | tee -a "${summary}" >&2
      fi
    done <<<"${numbers}"
    return 0
  fi
  local body="${report}.issue"
  # GitHub caps an issue body at 65,536 characters; the whole report stays in the run summary and the artifacts.
  {
    head -c 60000 "${report}"
    echo
    echo "(the whole report: the run summary and the \`perf-results-<part>\` artifacts of ${run_url})"
  } >"${body}"
  number="$(head -n 1 <<<"${numbers}")"
  if [[ -n ${number} ]]; then
    comment_on_issue "${number}" "${body}"
  else
    create_issue "${body}"
  fi
}

comment_on_issue() {
  local number=$1 body=$2
  if retry gh issue comment "${number}" --body-file "${body}"; then
    [[ -z ${FY_PERF_DAILY_OWNER:-} ]] || gh issue edit "${number}" --add-assignee "${FY_PERF_DAILY_OWNER}" || true
    echo "📝 commented on issue #${number}"
  else
    echo "⚠️ could not comment on issue #${number} (GitHub did not answer three times)" | tee -a "${summary}" >&2
  fi
}

# Opens the issue, with three tries. Before every try after the first the open issues are listed again: a create that failed after GitHub
# made the issue must not make a second one.
create_issue() {
  local body=$1 try numbers
  gh label create "${issue_label}" --color B60205 --description "The daily speed check is red" 2>/dev/null || true
  # The named owner (FY_PERF_DAILY_OWNER, set once in perf-daily.yaml) is assigned, so a red day reaches a person, not a channel.
  local assignee=()
  [[ -z ${FY_PERF_DAILY_OWNER:-} ]] || assignee=(--assignee "${FY_PERF_DAILY_OWNER}")
  for try in 1 2 3; do
    if [[ ${try} -gt 1 ]]; then
      sleep "${retry_seconds}"
      if ! numbers="$(open_issues)"; then continue; fi
      if [[ -n ${numbers} ]]; then
        echo "📝 issue #$(head -n 1 <<<"${numbers}") is open already (an earlier create made it): no second one opened"
        return 0
      fi
    fi
    if gh issue create --title "${issue_title}" --label "${issue_label}" "${assignee[@]}" --body-file "${body}"; then return 0; fi
  done
  echo "⚠️ could not open the issue \"${issue_title}\" (three tries): the run is red, the issue is not written" | tee -a "${summary}" >&2
}

# `watch`: see the header. One line per bad state, nothing when all is well, and it writes nothing anywhere.
watch() {
  local repo="${FY_PERF_DAILY_REPO:-}" branch="${issue_branch}"
  if [[ -z ${repo} ]] && ! repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null)"; then
    echo "perf-daily watch: could not ask GitHub which repository this is (set FY_PERF_DAILY_REPO)" >&2
    return 1
  fi
  local runs
  # Newest first: id, start (epoch seconds), page.
  if ! runs="$(gh api "repos/${repo}/actions/workflows/${workflow}/runs?branch=${branch}&per_page=100" \
    --jq '.workflow_runs[] | "\(.id) \(.run_started_at | fromdateiso8601) \(.html_url)"' 2>/dev/null)"; then
    echo "perf-daily watch: could not ask GitHub for the runs of ${workflow} on ${branch} in ${repo}" >&2
    return 1
  fi
  local now id started url state newest_id="" newest_url="" newest_state="" last_finished="" going_now=false
  now="$(date +%s)"
  while read -r id started url; do
    [[ -n ${id} ]] || continue
    # Both answers found, and the last hour (a run going now) seen: nothing older changes them.
    [[ -n ${newest_state} && -n ${last_finished} && $((now - started)) -gt 3600 ]] && break
    if ! state="$(run_state "${repo}" "${id}" 2>/dev/null)"; then
      echo "perf-daily watch: could not ask GitHub for the jobs of run ${id} in ${repo}" >&2
      return 1
    fi
    case "${state}" in
    measured-green | measured-red | unfinished)
      if [[ -z ${newest_state} ]]; then
        newest_id="${id}" newest_url="${url}" newest_state="${state}"
      fi
      ;;
    esac
    case "${state}" in
    measured-green | measured-red)
      [[ -n ${last_finished} ]] || last_finished="${started}"
      ;;
    active)
      [[ $((now - started)) -ge 3600 ]] || going_now=true
      ;;
    esac
  done <<<"${runs}"

  # Nothing is printed until GitHub has answered everything: a read that fails prints one stderr line and no stdout at all.
  local lines=()
  if [[ ${newest_state} == "unfinished" ]]; then
    lines+=("red ${newest_id} ${newest_url} did not finish")
  elif [[ ${newest_state} == "measured-red" ]]; then
    local files=""
    files="$(watch_failing_files "${repo}" "${newest_id}")" || files=""
    lines+=("red ${newest_id} ${newest_url} ${files:-see the run}")
  fi

  if [[ ${going_now} == false ]]; then
    local hours=""
    hours="$(watch_silent_hours "${repo}" "${branch}" "${now}" "${last_finished}")" || return 1
    [[ -z ${hours} ]] || lines+=("silent ${hours} h")
  fi
  [[ ${#lines[@]} -eq 0 ]] || printf '%s\n' "${lines[@]}"
  return 0
}

# How many hours the branch has gone unmeasured, or nothing when it has not. With a run that finished measuring (epoch `$4`): 36 h have
# passed since its start AND a commit came after its day ended (its start + 24 h), so a lost run stays said, and a push the day was
# rightly holding is not silence. With none ever: a push in the last 24 h (36 h). Fails when GitHub cannot be asked.
watch_silent_hours() {
  local repo=$1 branch=$2 now=$3 finished=$4 since hours=36 pushes
  if [[ -n ${finished} ]]; then
    [[ $((now - finished)) -gt $((36 * 3600)) ]] || return 0
    since="$(iso_at $((finished + 86400)))"
    hours=$(((now - finished) / 3600))
  else
    since="$(iso_at $((now - 86400)))"
  fi
  if ! pushes="$(gh api "repos/${repo}/commits?sha=${branch}&since=${since}&per_page=1" --jq 'length' 2>/dev/null)"; then
    echo "perf-daily watch: could not ask GitHub for the commits of ${branch} in ${repo}" >&2
    return 1
  fi
  if [[ ${pushes} -gt 0 ]]; then echo "${hours}"; fi
  return 0
}

# The first failing files (three at most) of one red run, from the `perf-failed:` lines in its parts' job logs; the names of the failed parts
# when no log can be read. Prints nothing when it knows nothing.
watch_failing_files() {
  local repo=$1 run=$2 jobs ids names id files=""
  jobs="$(gh api "repos/${repo}/actions/runs/${run}/jobs?per_page=100" 2>/dev/null)" || return 0
  ids="$(jq -r '.jobs[] | select((.name | startswith("Speed Tests")) and .conclusion == "failure") | .id' <<<"${jobs}")"
  while read -r id; do
    [[ -n ${id} ]] || continue
    files+="$(gh api "repos/${repo}/actions/jobs/${id}/logs" 2>/dev/null | sed -n 's/.*perf-failed: //p' | tr ' ' '\n' || true)"$'\n'
  done <<<"${ids}"
  files="$(sed '/^$/d' <<<"${files}" | sort -u)"
  if [[ -n ${files} ]]; then
    local count first
    count="$(wc -l <<<"${files}" | tr -d ' ')"
    first="$(head -n 3 <<<"${files}" | paste -sd, - | sed 's/,/, /g')"
    if [[ ${count} -gt 3 ]]; then echo "${first}, +$((count - 3)) more"; else echo "${first}"; fi
    return 0
  fi
  names="$(jq -r '[.jobs[] | select((.name | startswith("Speed Tests")) and .conclusion == "failure") | .name] | join(", ")' <<<"${jobs}")"
  [[ -z ${names} ]] || echo "${names} failed"
}

# Nothing here reads a file of the repository: `watch` is fed through a pipe and needs no clone at all.
case "${1:-}" in
gate) gate ;;
verdict) shift && verdict "$@" ;;
watch) watch ;;
*) echo "usage: $0 gate | verdict <dir> <gate-result> <gate-run> <speed-result> [<covered-by> [<covered-at>]] | watch" >&2 && exit 2 ;;
esac
