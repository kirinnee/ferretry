#!/usr/bin/env bash
set -euo pipefail

# The three decisions of perf-daily.yaml (the speed checks, once a day on `rebuild/5.0-after`), kept out of the workflow
# (docs/standards/ci-cd: a workflow step is a one-liner, the logic is a script). Plain bash, jq and gh: every job that
# calls it runs on a stock GitHub runner with no Nix, and `watch` runs on any computer that has a clone.
#
# WHY THIS EXISTS. The speed checks sat in int-after.yaml and ran red for days unseen: a landing proved by a train skips them, the
# dispatched nights were cancelled at their cap, and nobody took a cancel for red. Now they are a workflow of their own: a push
# measures at most once a day, RED IS RED, and an UNFINISHED run (cancelled, timed out, a part missing) is red too. One issue.
#
#   perf-daily.sh gate
#       A `push` measures UNLESS another run of this workflow on this branch STARTED in the last 24 h (FY_PERF_DAILY_HOURS) and
#       is still going or FINISHED measuring (every part of the matrix ended `success` or `failure`). A red FINISHED run holds
#       the day on purpose: a `workflow_dispatch` (always measures) is what proves a fix. A run that never measured (a skipped
#       push), a cancelled one, a timed-out one and one with a part missing hold NOTHING. A gate that cannot ask GitHub measures.
#       A skipped push says "measured by run <id> (started <time>)" and is green. Writes `run=true|false` and, when it skips,
#       `covered_by` and `covered_at` to $GITHUB_OUTPUT.
#
#   perf-daily.sh verdict <dir> <gate-result> <gate-run> <speed-result> [<covered-by> [<covered-at>]]
#       <dir> holds the downloaded `perf-results-<part>` artifacts (one folder each). The gate not succeeding is RED. The gate
#       saying no (run=false) is nothing to judge: green, no issue touched. Otherwise the speed result decides: `success` is green
#       and closes the issue; `failure` is red, "a measurement is over its budget"; anything else (cancelled, skipped though the
#       gate said run) is red, "the run did not finish". Red opens or comments on ONE issue "Daily speed check red" (label
#       `speed-red`, assigned to FY_PERF_DAILY_OWNER) with the failing files, their numbers and the parts that did not finish.
#       EXCEPTION, a SUPERSEDED push: the gate's concurrency group keeps one waiting job, so of three quick landings the middle one's gate ends
#       `cancelled`. With a NEWER run of this workflow on this branch that is no red day: "superseded by run <id>", exit 0, no issue touched.
#       A cancelled gate with no newer run, or a GitHub that cannot be asked, stays red.
#       Exit 1 on red. FY_PERF_DAILY_ISSUE_TITLE renames the issue (a probe branch uses it so it never touches the real one).
#
#   perf-daily.sh watch
#       For a timer on a computer outside GitHub: reads GitHub only, writes nothing, prints ONE line per bad state and NOTHING
#       when all is well. Exit 0 either way; exit 1 with one stderr line when GitHub cannot be asked.
#         red <run id> <run url> <first failing files | "did not finish">    the newest measured run did not end green
#         silent <hours> h                                                     the branch had a push in the last 24 h and no run
#                                                                              FINISHED measuring in the last 36 h
#       Any clone will do: git show origin/rebuild/5.0-after:scripts/ci/perf-daily.sh | bash -s watch
#       FY_PERF_DAILY_REPO (default: `gh repo view`), FY_PERF_DAILY_BRANCH (default: rebuild/5.0-after) and FY_PERF_DAILY_WORKFLOW
#       fix what it reads.
#
# What a run's measuring is, from GitHub (`run_state`): the workflow's `speed` job is a matrix of jobs named `Speed Tests (<i>/<n>)`.
#   active          the gate or a part has not ended, or the gate has and GitHub does not list the parts yet: the run is still going
#   measured-green  all n parts ended `success`
#   measured-red    all n parts ended and at least one is `failure`
#   unfinished      a part was cancelled, timed out or is missing: it measured nothing a verdict can stand on
#   none            no part ran (the gate skipped the push, or the run never got that far)

issue_title="${FY_PERF_DAILY_ISSUE_TITLE:-Daily speed check red}"
issue_label="speed-red"
workflow="${FY_PERF_DAILY_WORKFLOW:-perf-daily.yaml}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
run_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-unknown}/actions/runs/${GITHUB_RUN_ID:-0}"

emit_output() {
  [[ -n ${GITHUB_OUTPUT:-} ]] && printf '%s\n' "$1" >>"${GITHUB_OUTPUT}"
  return 0
}

# One run's state (see above) from the jobs of the run `$2` of repository `$1`. Fails when GitHub cannot be asked.
run_state() {
  # shellcheck disable=SC2016 # the jq program is single-quoted on purpose: $gate and $parts are jq variables
  gh api "repos/$1/actions/runs/$2/jobs?per_page=100" --jq '
    ([.jobs[] | select(.name == "Gate")] | first) as $gate
    | [.jobs[] | select(.name | startswith("Speed Tests")) | (.conclusion // "active")] as $parts
    | ([.jobs[] | select(.name | startswith("Speed Tests")) | .name | capture("\\([0-9]+/(?<n>[0-9]+)\\)")? | .n | tonumber] | max // 0) as $want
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

gate() {
  local event="${GITHUB_EVENT_NAME:-}" hours="${FY_PERF_DAILY_HOURS:-24}" branch="${GITHUB_REF_NAME:-}"
  local repo="${GITHUB_REPOSITORY:-}" current="${GITHUB_RUN_ID:-0}"
  # Only a push is gated: a dispatch always measures (it is how a fix is proved), as does any other event.
  if [[ ${event} != "push" ]]; then
    echo "📝 gate: ${event:-an unknown event} always measures" | tee -a "${summary}"
    emit_output "run=true"
    return 0
  fi
  local cutoff runs
  cutoff="$(date -u -d "${hours} hours ago" +%Y-%m-%dT%H:%M:%SZ)"
  if ! runs="$(gh api "repos/${repo}/actions/workflows/${workflow}/runs?branch=${branch}&per_page=50" \
    --jq "[.workflow_runs[] | select(.id != ${current}) | select(.run_started_at >= \"${cutoff}\") | \"\(.id) \(.run_started_at)\"] | .[]")"; then
    echo "⚠️ gate: could not list the runs of ${workflow}; measuring rather than skipping a push" | tee -a "${summary}"
    emit_output "run=true"
    return 0
  fi
  local id started state
  while read -r id started; do
    [[ -n ${id} ]] || continue
    if ! state="$(run_state "${repo}" "${id}")"; then
      echo "⚠️ gate: could not read the jobs of run ${id}; measuring" | tee -a "${summary}"
      emit_output "run=true"
      return 0
    fi
    # Only a run that is going or FINISHED measuring holds the day, a red one included (a dispatch proves the fix). A run that did not
    # finish (cancelled, timed out, a part missing) and one that never measured hold nothing: this push measures instead.
    if holds_the_day "${state}"; then
      local what="is still going"
      [[ ${state} == "measured-green" ]] && what="finished measuring, green"
      [[ ${state} == "measured-red" ]] && what="finished measuring, RED (a dispatch proves a fix)"
      echo "📝 gate: measured by run ${id} (started ${started}): it ${what}; this push is skipped" | tee -a "${summary}"
      emit_output "run=false"
      emit_output "covered_by=${id}"
      emit_output "covered_at=${started}"
      return 0
    fi
  done <<<"${runs}"
  echo "📝 gate: no run of ${workflow} on ${branch} is going or finished measuring in the last ${hours} h; measuring" | tee -a "${summary}"
  emit_output "run=true"
}

# The files `perf-failed:` lines of every part's summary.md name (perf-tier.sh writes one per part that had a file fail twice).
failed_files() {
  local dir=$1
  cat "${dir}"/*/summary.md 2>/dev/null | sed -n 's/^perf-failed: //p' | tr ' ' '\n' | sed '/^$/d' | sort -u || true
}

# The parts of THIS run that did not end success or failure, or are missing, one `name: conclusion` per line. Best effort: nothing when GitHub
# cannot be asked (the speed result alone then says the run did not finish).
unfinished_parts() {
  [[ -n ${GITHUB_REPOSITORY:-} && -n ${GITHUB_RUN_ID:-} ]] || return 0
  # shellcheck disable=SC2016 # the jq program is single-quoted on purpose: $want and $bad are jq variables
  gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?per_page=100" --jq '
    ([.jobs[] | select(.name | startswith("Speed Tests")) | .name | capture("\\([0-9]+/(?<n>[0-9]+)\\)")? | .n | tonumber] | max // 0) as $want
    | [.jobs[] | select(.name | startswith("Speed Tests")) | select(.conclusion != "success" and .conclusion != "failure" and .conclusion != "skipped") | "\(.name): \(.conclusion // "still going")"] as $bad
    | ([.jobs[] | select(.name | startswith("Speed Tests")) | select(.conclusion == "success" or .conclusion == "failure")] | length) as $done
    | $bad[], (if $want > 0 and ($bad | length) == 0 and $done < $want then "\($want - $done) of \($want) parts are missing" else empty end)' 2>/dev/null || true
}

# The id of a NEWER run of this workflow on this branch than this one (run ids grow with creation), or nothing. Fails when GitHub cannot be asked.
newer_run() {
  gh api "repos/${GITHUB_REPOSITORY:-}/actions/workflows/${workflow}/runs?branch=${GITHUB_REF_NAME:-}&per_page=50" \
    --jq "[.workflow_runs[] | select(.id > ${GITHUB_RUN_ID:-0}) | .id] | max // empty"
}

verdict() {
  local dir=${1:?usage: $0 verdict <dir> <gate-result> <gate-run> <speed-result> [<covered-by> [<covered-at>]]}
  local gate_result=${2:?usage: $0 verdict <dir> <gate-result> <gate-run> <speed-result>} gate_run=${3-} speed_result=${4-}
  local covered_by=${5:-} covered_at=${6:-}
  local report="${dir}/report.md" headline=""
  mkdir -p "${dir}"
  # A push whose WAITING gate a newer push replaced is not a day: that newer run decides.
  if [[ ${gate_result} == "cancelled" && ${GITHUB_EVENT_NAME:-} == "push" ]]; then
    local newer
    if newer="$(newer_run)" && [[ -n ${newer} ]]; then
      echo "📝 superseded by run ${newer}: this push's gate was cancelled by a newer push, which decides; nothing to judge, no issue opened or closed" | tee -a "${summary}"
      return 0
    fi
  fi
  # The gate not succeeding means nothing was decided: the day was not measured. RED, never "skipped".
  if [[ ${gate_result} != "success" ]]; then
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
    headline="a measurement is over its budget"
  elif [[ ${speed_result} == "skipped" ]]; then
    headline="the run did not finish: the speed parts were skipped though the gate said run"
  else
    headline="the run did not finish (the speed parts ended ${speed_result:-with no result})"
  fi

  local over unfinished
  over="$(failed_files "${dir}")"
  unfinished="$(unfinished_parts)"
  # A part that did not end beside one that failed: the result reads `failure`, and both facts belong in the headline.
  if [[ ${speed_result} == "failure" && -n ${unfinished} ]]; then
    headline="${headline}, and the run did not finish"
  fi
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
    if [[ -n ${unfinished} ]]; then
      echo "## Did not finish"
      echo
      awk '{ print "- " $0 }' <<<"${unfinished}"
      echo
    fi
    if [[ ${speed_result} == "failure" && -z ${over} && -z ${unfinished} ]]; then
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

# One open issue carries the red days. Red: comment on it, or open it. Green: close it. Every `gh` here uses the job's GITHUB_TOKEN
# (GH_TOKEN) and `issues: write` on the verdict job only.
settle_issue() {
  local state=$1 report=$2
  local number body="${report}.issue"
  number="$(gh issue list --state open --label "${issue_label}" --limit 100 --json number,title \
    --jq "[.[] | select(.title == \"${issue_title}\") | .number] | first // empty")"
  if [[ ${state} == "green" ]]; then
    [[ -z ${number} ]] && return 0
    gh issue close "${number}" --comment "Green again: ${run_url}"
    echo "📝 closed issue #${number}"
    return 0
  fi
  # GitHub caps an issue body at 65,536 characters; the whole report stays in the run summary and the artifacts.
  {
    head -c 60000 "${report}"
    echo
    echo "(the whole report: the run summary and the \`perf-results-<part>\` artifacts of ${run_url})"
  } >"${body}"
  if [[ -n ${number} ]]; then
    gh issue comment "${number}" --body-file "${body}"
    [[ -z ${FY_PERF_DAILY_OWNER:-} ]] || gh issue edit "${number}" --add-assignee "${FY_PERF_DAILY_OWNER}" || true
    echo "📝 commented on issue #${number}"
    return 0
  fi
  gh label create "${issue_label}" --color B60205 --description "The daily speed check is red" 2>/dev/null || true
  # The named owner (FY_PERF_DAILY_OWNER, set once in perf-daily.yaml) is assigned, so a red day reaches a person, not a channel.
  local assignee=()
  [[ -z ${FY_PERF_DAILY_OWNER:-} ]] || assignee=(--assignee "${FY_PERF_DAILY_OWNER}")
  gh issue create --title "${issue_title}" --label "${issue_label}" "${assignee[@]}" --body-file "${body}"
}

# `watch`: see the header. One line per bad state, nothing when all is well, and it writes nothing anywhere.
watch() {
  local repo="${FY_PERF_DAILY_REPO:-}" branch="${FY_PERF_DAILY_BRANCH:-rebuild/5.0-after}"
  if [[ -z ${repo} ]] && ! repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null)"; then
    echo "perf-daily watch: could not ask GitHub which repository this is (set FY_PERF_DAILY_REPO)" >&2
    return 1
  fi
  local runs
  # Newest first: id, start (epoch seconds), page.
  if ! runs="$(gh api "repos/${repo}/actions/workflows/${workflow}/runs?branch=${branch}&per_page=50" \
    --jq '.workflow_runs[] | "\(.id) \(.run_started_at | fromdateiso8601) \(.html_url)"' 2>/dev/null)"; then
    echo "perf-daily watch: could not ask GitHub for the runs of ${workflow} on ${branch} in ${repo}" >&2
    return 1
  fi
  local now id started url state newest_id="" newest_url="" newest_state="" last_finished=""
  now="$(date +%s)"
  while read -r id started url; do
    [[ -n ${id} ]] || continue
    # Both answers found: nothing older changes them.
    [[ -n ${newest_state} && -n ${last_finished} ]] && break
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

  # SILENT: a push in the last 24 h and no run that FINISHED measuring in the last 36 h.
  local since pushes
  since="$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)"
  if ! pushes="$(gh api "repos/${repo}/commits?sha=${branch}&since=${since}&per_page=1" --jq 'length' 2>/dev/null)"; then
    echo "perf-daily watch: could not ask GitHub for the commits of ${branch} in ${repo}" >&2
    return 1
  fi
  if [[ ${pushes} -gt 0 ]] && { [[ -z ${last_finished} ]] || [[ $((now - last_finished)) -gt $((36 * 3600)) ]]; }; then
    local hours=36
    [[ -z ${last_finished} ]] || hours=$(((now - last_finished) / 3600))
    lines+=("silent ${hours} h")
  fi
  [[ ${#lines[@]} -eq 0 ]] || printf '%s\n' "${lines[@]}"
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
