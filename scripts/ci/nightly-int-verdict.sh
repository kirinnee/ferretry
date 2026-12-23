#!/usr/bin/env bash
set -euo pipefail

# The two decisions of int-after.yaml (the full integration set on `rebuild/5.0-after`), kept out of the workflow
# (docs/standards/ci-cd: a workflow step is a one-liner, the logic is a script). Plain bash, jq and gh: both jobs run on
# a stock GitHub runner with no Nix.
#
#   nightly-int-verdict.sh gate
#       Decide whether the full set runs: ONE rule, a 2-HOUR WINDOW (FY_NIGHTLY_GATE_HOURS, default 2), applied to a push to
#       the base branch and to a dispatch that asks for it with `gate: true`. Decided 2026-12-11 by the lead after a skipped
#       push hid a base break (#3183); a run per push would be ~45 runner-hours a day and starve the pull requests' full-ci.
#       The set runs unless some OTHER run of this workflow on this branch STARTED its integration part in the last 2 hours
#       and that part is GREEN or STILL GOING. A red, timed-out or cancelled part never takes the slot, and neither does a
#       run that skipped it or never reached it: the next push proves the fix. A push inside the window is skipped and says
#       "covered by run <id> (started <time>)"; the Guard then waits for that run's end. A plain dispatch (and any other
#       event) always runs. Writes `run=true|false` and, when it skips, `covered_by` and `covered_at` to $GITHUB_OUTPUT.
#       A gate that cannot ask GitHub says so and RUNS: a broken gate must never skip a push.
#
#   nightly-int-verdict.sh guard <gate-result> <int-result> <gate-run> <covered-by> [<covered-at> [<proof-url>]]
#       The push is RED when the integration job was skipped without a reason: the gate itself did not succeed, the
#       gate said `run=true` and the job was skipped anyway, or the gate skipped it and cites no covering run. The cited
#       run must have its integration part ENDED `success` (read from GitHub). A covering run that is still RUNNING is WAITED
#       for (poll every FY_GUARD_POLL_SECONDS, 60; at most FY_GUARD_WAIT_SECONDS, 3300 s = 55 min, inside the Guard job's own
#       60-minute timeout) and the push takes whatever it ends as: a covering run that is then cancelled, failed or timed
#       out leaves the push RED, never green-but-untested (push 217c8d1762 was skipped under a running dispatch that was
#       then cancelled, and nothing covered it). A job that ran is the verdict job's to judge, so the guard passes it.
#       No loop: nothing here starts a run; the next push's gate sees the red covering run and runs the set.
#       A skip can also be vouched for by a TRAIN PROOF (<proof-url>, scripts/ci/int-after-reuse.sh: this tree already passed
#       the whole set in the green pull_request run of ci.yaml that the merged train carries). The guard re-reads that run
#       itself and passes only when it is a plain run URL of this repository, a ci.yaml pull_request run, and ended success;
#       any other state (or a read that fails) leaves the push red. The proof's own checks (tree, train branch, statuses) were
#       made by the gate, whose output nobody else can write.
#
#   nightly-int-verdict.sh verdict <parts-dir> <int-job-result> [<shards-result> [<covered-by> [<covered-at> [<proof-url>]]]]
#       A push whose integration job was skipped under a covering run (<covered-by>, named by the gate) says "covered by
#       run <id> (started <time>)", exits 0 and touches no issue: the Guard job is what holds it to that run's end. The same
#       holds for a skip under a train proof (<proof-url>): "proved by train run <url>". Any other skipped push is red.
#       Judge the night from the logs and the per-shard `<shard>.expected` file lists (integration.sh writes them) of the
#       `integration-parts` artifact. RED when the job did not succeed, a shard
#       exited non-zero or left no exit file, a test file failed, or any file never started or never finished: a
#       timeout or a cancel is red, never "cancelled", and it says "files never started: N" per shard.
#       Writes <parts-dir>/<shard>.files.tsv (file, state) and <parts-dir>/report.md, then opens or comments on
#       ONE issue titled "Nightly full CI red" (label nightly-red) on red, and closes it on green.
#       EXCEPTION, a SUPERSEDED push: the shard concurrency group holds one running and one waiting run, so a newer push
#       replaces the WAITING run and its shards end `cancelled` before a single file started. When a PUSH's shards
#       (<shards-result>, default <int-job-result>) were cancelled, no shard log shows a file started, and a NEWER run of this
#       workflow exists on this branch, the verdict says "superseded by run N", exits 0 and touches no issue (at ~140
#       pushes a day a red-and-issue per replaced run would flap all day). A cancel with no newer run, or after a file
#       started (a timeout reads `cancelled` too), stays red.
#
# How a file is found in a log: bun (under GITHUB_ACTIONS) opens every test file with a `::group::<path>:` line and
# closes it with `::endgroup::`; a `(fail)` line between them is that file's. The summary bun prints at the very end
# repeats every `(fail)` AFTER the last endgroup, so it is never counted twice.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

issue_title="Nightly full CI red"
issue_label="nightly-red"
workflow="${FY_NIGHTLY_WORKFLOW:-int-after.yaml}"
job_name="${FY_NIGHTLY_INT_JOB:-Integration Tests}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
run_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-unknown}/actions/runs/${GITHUB_RUN_ID:-0}"

emit_output() {
  [[ -n ${GITHUB_OUTPUT:-} ]] && printf '%s\n' "$1" >>"${GITHUB_OUTPUT}"
  return 0
}

# What a run's integration part is, from GitHub: the integration set is a matrix of `Integration Shards (<part>)` jobs and one judge
# job named `${job_name}` that needs them. Prints `success` when the judge ended green, `active` while any of it is not over (a shard
# going, the judge not listed or not started yet), the conclusion of the first part or judge that ended NOT green (a shard that failed
# or timed out is red at once, even while the judge still runs; so is a nightly `Performance Tests (<part>)` job (the perf tier is a matrix of parts, int-after.yaml `perf`)
# that did not end green, which a green judge does not cover; a part ABSENT from the list - fewer `Performance Tests (i/n)` jobs than the n in their names - prints `perf-incomplete`), and `none` when the run has none of these jobs (never reached them,
# or the gate skipped them: a skipped judge also prints `skipped`).
int_state() {
  gh api "repos/${GITHUB_REPOSITORY:-}/actions/runs/$1/jobs" --jq "
    ([.jobs[] | select(.name == \"${job_name}\") | (.conclusion // \"active\")] | first) as \$judge
    | [.jobs[] | select(.name | startswith(\"Integration Shards\")) | (.conclusion // \"active\")] as \$shards
    | ([\$shards[] | select(. != \"active\" and . != \"success\")] | first) as \$bad
    | ([.jobs[] | select(.name | startswith(\"Performance Tests\"))] | map(.name)) as \$perfnames
    | ([\$perfnames[] | capture(\"\\\\([0-9]+/(?<n>[0-9]+)\\\\)\")? | .n | tonumber] | max // 0) as \$perfwant
    | ([.jobs[] | select(.name | startswith(\"Performance Tests\")) | (.conclusion // \"active\")] | map(select(. != \"success\" and . != \"skipped\")) | first) as \$perf
    | if \$bad != null then \$bad
      elif \$judge == \"success\" and \$perf != null then \$perf
      elif \$judge == \"success\" and (\$perfnames | length) < \$perfwant then \"perf-incomplete\"
      elif \$judge != null and \$judge != \"active\" then \$judge
      elif \$judge == null and (\$shards | length) == 0 then \"none\"
      else \"active\" end"
}

# The id of a NEWER run of this workflow on this branch than the current one (run ids grow with creation), or nothing. Fails
# (so the caller stays red) when GitHub cannot be asked.
newer_run() {
  gh api "repos/${GITHUB_REPOSITORY:-}/actions/workflows/${workflow}/runs?branch=${GITHUB_REF_NAME:-}&per_page=50" \
    --jq "[.workflow_runs[] | select(.id > ${GITHUB_RUN_ID:-0}) | .id] | max // empty"
}

# A job conclusion that holds the window's slot: green, or not over yet.
covers_the_window() {
  [[ $1 == "success" || $1 == "active" ]]
}

gate() {
  local event="${GITHUB_EVENT_NAME:-}" hours="${FY_NIGHTLY_GATE_HOURS:-2}" branch="${GITHUB_REF_NAME:-}"
  local repo="${GITHUB_REPOSITORY:-}" current="${GITHUB_RUN_ID:-0}"
  # A push and a dispatch that asks for the window are gated; a plain dispatch (and any other event) always runs.
  if [[ ! (${event} == "push" || (${event} == "workflow_dispatch" && ${FY_NIGHTLY_GATE_INPUT:-false} == "true")) ]]; then
    echo "📝 gate: ${event} always runs the full set" | tee -a "${summary}"
    emit_output "run=true"
    return 0
  fi
  local cutoff runs
  cutoff="$(date -u -d "${hours} hours ago" +%Y-%m-%dT%H:%M:%SZ)"
  if ! runs="$(gh api "repos/${repo}/actions/workflows/${workflow}/runs?branch=${branch}&per_page=50" \
    --jq "[.workflow_runs[] | select(.id != ${current}) | select(.run_started_at >= \"${cutoff}\") | \"\(.id) \(.run_started_at)\"] | .[]")"; then
    echo "⚠️ gate: could not list the runs of ${workflow}; running the full set rather than skipping a push" | tee -a "${summary}"
    emit_output "run=true"
    return 0
  fi
  local id started state
  while read -r id started; do
    [[ -n ${id} ]] || continue
    if ! state="$(int_state "${id}")"; then
      echo "⚠️ gate: could not read the jobs of run ${id}; running the full set" | tee -a "${summary}"
      emit_output "run=true"
      return 0
    fi
    # Only a part that PASSED or is still going has taken the slot. `skipped` (a gated run), `none` (a run that never
    # reached the part) and a part that failed, timed out or was cancelled do not: a red run is not a verdict on the
    # window, and a fix pushed after it must be proven by the next push, not hidden behind it.
    if covers_the_window "${state}"; then
      echo "📝 gate: covered by run ${id} (started ${started}): it started the full set on ${branch} in the last ${hours} h (${state}); this run is skipped" | tee -a "${summary}"
      emit_output "run=false"
      emit_output "covered_by=${id}"
      emit_output "covered_at=${started}"
      return 0
    fi
  done <<<"${runs}"
  echo "📝 gate: no run of ${workflow} on ${branch} started the full set in the last ${hours} h (green or still going); running it" | tee -a "${summary}"
  emit_output "run=true"
}

# A skip under a train proof: the run the gate cited must be this repository's own pull_request run of ci.yaml that ENDED success.
guard_proof() {
  local url=$1 prefix="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/" id run ok
  if [[ -z ${GITHUB_REPOSITORY:-} || ${url} != "${prefix}"* ]]; then
    echo "❌ guard: the train proof '${url}' is not a run of this repository" | tee -a "${summary}" >&2
    return 1
  fi
  id=${url#"${prefix}"}
  if [[ ! ${id} =~ ^[0-9]+$ ]]; then
    echo "❌ guard: the train proof '${url}' is not a plain run URL" | tee -a "${summary}" >&2
    return 1
  fi
  if ! run="$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${id}")" ||
    ! ok="$(jq -r '.path == ".github/workflows/ci.yaml" and .event == "pull_request" and .conclusion == "success"' <<<"${run}")"; then
    echo "❌ guard: could not read the train proof run ${id}; a skip nobody can vouch for is red" | tee -a "${summary}" >&2
    return 1
  fi
  if [[ ${ok} != "true" ]]; then
    echo "❌ guard: the integration job was skipped under a train proof, but run ${id} is not a successful pull_request run of ci.yaml: nothing tested ${GITHUB_SHA:-this commit}" | tee -a "${summary}" >&2
    return 1
  fi
  echo "✅ guard: proved by train run ${url}: this tree already passed the full set there" | tee -a "${summary}"
}

guard() {
  local gate_result=${1:-} int_result=${2:-} gate_run=${3:-} covered_by=${4:-} covered_at=${5:-} proof_url=${6:-}
  local repo="${GITHUB_REPOSITORY:-}"
  if [[ ${int_result} != "skipped" ]]; then
    echo "✅ guard: the integration job ran (${int_result}); the verdict job judges it" | tee -a "${summary}"
    return 0
  fi
  if [[ ${gate_result} != "success" ]]; then
    echo "❌ guard: the integration job was skipped because the gate did not succeed (${gate_result:-unknown}): the full set did not run for ${GITHUB_SHA:-this commit}" | tee -a "${summary}" >&2
    return 1
  fi
  if [[ ${gate_run} != "false" ]]; then
    echo "❌ guard: the gate said run=${gate_run:-<nothing>} and the integration job was skipped anyway" | tee -a "${summary}" >&2
    return 1
  fi
  if [[ -z ${covered_by} && -n ${proof_url} ]]; then
    guard_proof "${proof_url}"
    return
  fi
  if [[ -z ${covered_by} ]]; then
    echo "❌ guard: the gate skipped the integration job and names no covering run" | tee -a "${summary}" >&2
    return 1
  fi
  local poll="${FY_GUARD_POLL_SECONDS:-60}" budget="${FY_GUARD_WAIT_SECONDS:-3300}"
  local waited=0 state="" failed_reads=0 announced=0
  while :; do
    if state="$(int_state "${covered_by}")"; then
      failed_reads=0
    else
      # The first read failing is red at once (a skip nobody can vouch for). Once the run was seen going, one flaky read in
      # a long wait must not turn the push red: three in a row do.
      failed_reads=$((failed_reads + 1))
      if [[ ${announced} -eq 0 || ${failed_reads} -ge 3 ]]; then
        echo "❌ guard: could not read the covering run ${covered_by}; a skip nobody can vouch for is red" | tee -a "${summary}" >&2
        return 1
      fi
      state="active"
    fi
    if [[ ${state} == "success" ]]; then
      echo "✅ guard: covered by run ${covered_by}${covered_at:+ (started ${covered_at})}: its full set ended green" | tee -a "${summary}"
      return 0
    fi
    if [[ ${state} != "active" ]]; then
      echo "❌ guard: the integration job was skipped and the covering run ${covered_by} did not end green (${state}): nothing tested ${GITHUB_SHA:-this commit}" | tee -a "${summary}" >&2
      return 1
    fi
    if [[ ${waited} -ge ${budget} ]]; then
      echo "❌ guard: the covering run ${covered_by} did not finish in ${budget} s; nothing vouches for ${GITHUB_SHA:-this commit}" | tee -a "${summary}" >&2
      return 1
    fi
    if [[ ${announced} -eq 0 ]]; then
      announced=1
      echo "📝 guard: covered by run ${covered_by}${covered_at:+ (started ${covered_at})}, which is still running; waiting for it (up to ${budget} s)" | tee -a "${summary}"
    fi
    sleep "${poll}"
    waited=$((waited + (poll > 0 ? poll : 1)))
  done
}

# Files named by a log: STARTED, FINISHED and FAILING, one path per line each, in the order bun printed them.
log_files() {
  local log=$1 out=$2
  : >"${out}.started" && : >"${out}.finished" && : >"${out}.failing"
  [[ -f ${log} ]] || return 0
  awk -v out="${out}" '
    /^::group::.*\.test\.tsx?:$/ { f = $0; sub(/^::group::/, "", f); sub(/:$/, "", f); sub(/^\.\//, "", f); cur = f; print f >> (out ".started"); next }
    /^::endgroup::/ { if (cur != "") print cur >> (out ".finished"); cur = ""; next }
    /^\(fail\) / { if (cur != "") print cur >> (out ".failing") }
  ' "${log}"
}

# One markdown bullet per line of a file, the path in code ticks.
bullets() {
  awk '{ print "- `" $0 "`" }' "$1"
}

verdict() {
  local dir=${1:?usage: $0 verdict <parts-dir> <int-job-result> [<shards-result> [<covered-by> [<covered-at>]]]} int_result=${2:?usage: $0 verdict <parts-dir> <int-job-result> [<shards-result>]}
  local shards_result=${3:-${int_result}} covered_by=${4:-} covered_at=${5:-} proof_url=${6:-}
  local groups="config/test-groups.json" red=0 report="${dir}/report.md"
  # A PUSH skips the integration job only under a covering run the gate named; the Guard job holds the push to that run's end.
  if [[ ${int_result} == "skipped" && ${GITHUB_EVENT_NAME:-} == "push" && -n ${covered_by} ]]; then
    echo "✅ covered by run ${covered_by}${covered_at:+ (started ${covered_at})}: it started the full set inside the 2 h window and the Guard waits for its end; nothing to judge here, no issue opened or closed" | tee -a "${summary}"
    return 0
  fi
  if [[ ${int_result} == "skipped" && ${GITHUB_EVENT_NAME:-} == "push" && -n ${proof_url} ]]; then
    echo "✅ proved by train run ${proof_url}: this tree already passed the full set there and the Guard re-reads that run; nothing to judge here, no issue opened or closed" | tee -a "${summary}"
    return 0
  fi
  # Any other skipped push is red (no issue: nothing ran to report on).
  if [[ ${int_result} == "skipped" && ${GITHUB_EVENT_NAME:-} == "push" ]]; then
    echo "❌ the integration job was skipped on a push with no covering run: the full set must run" | tee -a "${summary}" >&2
    return 1
  fi
  # A skipped integration job is not a night: nothing ran, so there is nothing to judge, no issue to open or close.
  if [[ ${int_result} == "skipped" ]]; then
    echo "📝 the integration job was skipped (the 2 h gate); nothing to judge, no issue opened or closed" | tee -a "${summary}"
    return 0
  fi
  # A SUPERSEDED push is not a night: its waiting run was replaced by a newer push before any shard started.
  if [[ ${GITHUB_EVENT_NAME:-} == "push" && (${shards_result} == "cancelled" || ${int_result} == "cancelled") ]] &&
    ! grep -qs '^::group::' "${dir}"/*.log; then
    local newer
    if newer="$(newer_run)" && [[ -n ${newer} ]]; then
      echo "📝 superseded by run ${newer}: this push's integration run was cancelled before any file started, replaced by a newer run on ${GITHUB_REF_NAME:-this branch}; nothing to judge, no issue opened or closed" | tee -a "${summary}"
      return 0
    fi
  fi
  # Global on purpose: the EXIT trap runs after this function's locals are gone.
  work="$(mktemp -d)"
  trap 'rm -rf "${work}"' EXIT
  mkdir -p "${dir}"
  {
    echo "# Full integration set: ${run_url}"
    echo
    echo "Integration job: **${int_result}**. Commit \`${GITHUB_SHA:-unknown}\`, event \`${GITHUB_EVENT_NAME:-unknown}\`."
    echo
    echo "| Shard | Exit | Files | Started | Finished | Failing | Never started |"
    echo "| --- | --- | --- | --- | --- | --- | --- |"
  } >"${report}"
  [[ ${int_result} == "success" ]] || red=1
  # The performance tier runs beside the integration set in the nightly (int-after.yaml's `perf` job) and a red one makes the night red:
  # FY_NIGHTLY_PERF_RESULT is that job's result; empty or skipped is no verdict, so the checks that never set it are unchanged.
  local perf_result="${FY_NIGHTLY_PERF_RESULT:-}"
  if [[ -n ${perf_result} && ${perf_result} != "success" && ${perf_result} != "skipped" ]]; then
    red=1
    echo "❌ performance tests: ${perf_result}" >&2
    echo "Performance tests: **${perf_result}** (the \`perf-results-<part>\` artifacts of ${run_url}, one per part).  " >>"${report}"
  fi
  # The FULL COUNTS (int-after.yaml's `full-counts` job: the tests that run FY_TEST_FULL=1 versions, config/full-tests.txt) are judged the same way.
  local full_result="${FY_NIGHTLY_FULL_RESULT:-}"
  if [[ -n ${full_result} && ${full_result} != "success" && ${full_result} != "skipped" ]]; then
    red=1
    echo "❌ full-count tests: ${full_result}" >&2
    echo "Full-count tests (FY_TEST_FULL=1): **${full_result}** (the log of the \`full-counts\` job of ${run_url}).  " >>"${report}"
  fi
  local detail="${work}/detail.md"
  : >"${detail}"
  local shard
  while IFS= read -r shard; do
    local files="${work}/${shard}" exit_code
    # The files the shard ran come from the integration job (integration.sh writes <shard>.expected): this job has no Bun,
    # so it cannot ask group-files.sh. A missing or empty list is red and loud, never an empty list that blinds the check.
    if [[ -s ${dir}/${shard}.expected ]]; then
      sed 's|^\./||' "${dir}/${shard}.expected" >"${files}.expected"
    else
      echo "❌ ${shard}: no list of the files of the group (${dir}/${shard}.expected is missing or empty)" >&2
      : >"${files}.expected"
      red=1
    fi
    log_files "${dir}/${shard}.log" "${files}"
    sort -u "${files}.expected" >"${files}.e"
    sort -u "${files}.started" >"${files}.s"
    sort -u "${files}.finished" >"${files}.f"
    sort -u "${files}.failing" >"${files}.x"
    comm -23 "${files}.e" "${files}.s" >"${files}.never"
    comm -23 "${files}.s" "${files}.f" >"${files}.open"
    exit_code="missing"
    if [[ -f ${dir}/${shard}.tsv ]]; then
      exit_code="$(awk -F'\t' 'NR == 1 { print $2 }' "${dir}/${shard}.tsv")"
    fi
    {
      awk '{ print $0 "\tfailed" }' "${files}.x"
      comm -23 <(comm -12 "${files}.s" "${files}.f") "${files}.x" | awk '{ print $0 "\tfinished" }'
      awk '{ print $0 "\tinterrupted" }' "${files}.open"
      awk '{ print $0 "\tnever-started" }' "${files}.never"
    } >"${dir}/${shard}.files.tsv"
    local n_expected n_started n_finished n_failing n_never n_open
    n_expected="$(wc -l <"${files}.e" | tr -d ' ')"
    n_started="$(wc -l <"${files}.s" | tr -d ' ')"
    n_finished="$(wc -l <"${files}.f" | tr -d ' ')"
    n_failing="$(wc -l <"${files}.x" | tr -d ' ')"
    n_never="$(wc -l <"${files}.never" | tr -d ' ')"
    n_open="$(wc -l <"${files}.open" | tr -d ' ')"
    echo "| ${shard} | ${exit_code} | ${n_expected} | ${n_started} | ${n_finished} | ${n_failing} | ${n_never} |" >>"${report}"
    if [[ ${exit_code} != "0" || ${n_failing} -gt 0 || ${n_never} -gt 0 || ${n_open} -gt 0 ]]; then
      red=1
      {
        echo "## ${shard}: exit ${exit_code}, files never started: ${n_never}"
        echo
        if [[ ${n_open} -gt 0 ]]; then
          echo "Started and never finished (${n_open}):"
          bullets "${files}.open"
          echo
        fi
        if [[ ${n_failing} -gt 0 ]]; then
          echo "Files with a failing test (${n_failing}):"
          bullets "${files}.x"
          echo
        fi
        if [[ ${n_never} -gt 0 ]]; then
          echo "Files never started (${n_never}):"
          bullets "${files}.never"
          echo
        fi
      } >>"${detail}"
      echo "❌ ${shard}: exit ${exit_code}, files never started: ${n_never}, started but not finished: ${n_open}, files with a failing test: ${n_failing}" >&2
    else
      echo "✅ ${shard}: exit 0, all ${n_expected} files started and finished" >&2
    fi
  done < <(jq -r '.int[].name' "${groups}")
  {
    echo
    cat "${detail}"
    # integration.sh's memory log (a sample every 15 s): its low point and its last sample, so a job the kernel killed for
    # memory reads as that, not as six shards that "never finished" a file.
    local memory
    for memory in "${dir}"/memory*.log; do
      [[ -s ${memory} ]] || continue
      echo "## Memory (integration.sh samples every 15 s: ${memory##*/} in the integration-parts artifacts)"
      echo
      echo "- lowest available: \`$(sort -t$'\t' -k2.10n "${memory}" | head -1)\`"
      echo "- last sample: \`$(tail -1 "${memory}")\`"
      echo
    done
  } >>"${report}"
  cat "${report}" >>"${summary}"

  if [[ ${red} -eq 0 ]]; then
    echo "✅ the full integration set is green: ${run_url}"
    settle_issue green "${report}"
    return 0
  fi
  echo "❌ the full integration set is RED (a timeout or cancel counts): ${run_url}" >&2
  settle_issue red "${report}"
  return 1
}

# One open issue carries the red nights. Red: comment on it, or open it. Green: close it. Every `gh` here uses the
# job's GITHUB_TOKEN (GH_TOKEN) and `issues: write` on the verdict job only.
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
  # GitHub caps an issue body at 65,536 characters; the whole report stays in the run summary and the artifact.
  {
    head -c 60000 "${report}"
    echo
    echo "(full lists: the run summary and the \`integration-files\` artifact of ${run_url})"
  } >"${body}"
  if [[ -n ${number} ]]; then
    gh issue comment "${number}" --body-file "${body}"
    [[ -z ${FY_NIGHTLY_OWNER:-} ]] || gh issue edit "${number}" --add-assignee "${FY_NIGHTLY_OWNER}" || true
    echo "📝 commented on issue #${number}"
    return 0
  fi
  gh label create "${issue_label}" --color B60205 --description "The nightly full integration set is red" 2>/dev/null || true
  # The named owner (FY_NIGHTLY_OWNER, set once in int-after.yaml) is assigned, so a red night reaches a person, not a channel.
  local assignee=()
  [[ -z ${FY_NIGHTLY_OWNER:-} ]] || assignee=(--assignee "${FY_NIGHTLY_OWNER}")
  gh issue create --title "${issue_title}" --label "${issue_label}" "${assignee[@]}" --body-file "${body}"
}

case "${1:-}" in
gate) gate ;;
verdict) shift && verdict "$@" ;;
guard) shift && guard "$@" ;;
*) echo "usage: $0 gate | verdict <parts-dir> <int-job-result> [<shards-result> [<covered-by> [<covered-at> [<proof-url>]]]] | guard <gate-result> <int-result> <gate-run> <covered-by> [<covered-at> [<proof-url>]]" >&2 && exit 2 ;;
esac
