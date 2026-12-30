#!/usr/bin/env bash
set -euo pipefail

# Tests run offline: no booted daemon follows the published model catalog, asks the hosted relay directory
# or checks for updates.
export FY_MODEL_CATALOG="${FY_MODEL_CATALOG:-off}"
export FY_LOCAL_MODELS="${FY_LOCAL_MODELS:-off}"
export FY_RELAY_DIRECTORY_ORIGIN="${FY_RELAY_DIRECTORY_ORIGIN:-off}"
export FY_UPDATE_CHECK="${FY_UPDATE_CHECK:-off}"

mode="${1:-}"
group="${2:-}"
[[ ${mode} != "unit" && ${mode} != "int" && ${mode} != "sit" && ${mode} != "realworld" && ${mode} != "perf" ]] && echo "❌ usage: $0 <unit|int|sit|realworld|perf> [group]" >&2 && exit 2
[[ (${mode} == "realworld" || ${mode} == "perf") && -n ${group} ]] && echo "❌ the ${mode} tier has no groups" >&2 && exit 2
[[ ${mode} == "sit" && -n ${group} && ${group} != "a" && ${group} != "b" && ${group} != "c" ]] && echo "❌ the sit tier runs whole or as part a, b or c, not ${group}" >&2 && exit 2

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

./scripts/ci/setup.sh
./scripts/validate/pinned-toolchain.sh
# The hosts and the test host import the git-ignored generated registries: regenerate them first.
./scripts/local/gen.sh

# How many test files a tier directory holds across every workspace package (any depth).
tier_file_count() {
  find packages -path '*/node_modules' -prune -o -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) -path "*/tests/$1/*" -print | wc -l | tr -d ' '
}
# A whole-tier run (realworld, SIT) with no test file at all says so and passes, out loud in the job summary:
# Bun fails a run that matches nothing, and a tier nobody has written yet is not a failing tier. The day the
# first file lands, the tier runs it.
empty_tier() {
  echo "⚠️ the $1 tier holds no test file yet (packages/**/tests/$2/): nothing to run" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
}
if [[ ${mode} == "realworld" ]]; then
  # THE REALWORLD TIER (bunfig.realworld.toml): machine-dependent tests, swept like every other tier but
  # with no ledger, no quarantine and no rerun — a failure here files an issue, it never gates anything.
  [[ "$(tier_file_count realworld)" -eq 0 ]] && empty_tier realworld realworld
  mkdir -p coverage/realworld
  echo "🧪 Running realworld tests..."
  set +e
  ./scripts/test/swept.sh bun test --config=bunfig.realworld.toml --timeout 120000 --reporter=junit --reporter-outfile=coverage/realworld/junit.xml 2>&1 | tee coverage/realworld/console.log
  realworld_status=${PIPESTATUS[0]}
  set -e
  [[ ${realworld_status} -ne 0 ]] && echo "❌ realworld tests failed (exit ${realworld_status})" >&2 && exit "${realworld_status}"
  echo "✅ realworld tests passed"
  exit 0
fi
if [[ ${mode} == "perf" ]]; then
  # THE PERF TIER (bunfig.perf.toml): every speed or size budget, in its own CI job (`perf`) with nothing but perf
  # tests on the runner. FY_CI_PERF_PARALLEL bun processes (default 1; CI sets it to HALF the runner's vCPUs, so every
  # process keeps a spare core for its GC and JIT threads and a budget measures the code, not a neighbour). No ledger,
  # so the files are dealt one by one, round robin in path order: the same split on every run. The runner, its
  # verdict (REPORT-ONLY on a pull request, BLOCKING with one re-run of the failing files on main) and its summary
  # live in scripts/ci/perf-tier.sh; this branch only enumerates the files.
  # ONE enumeration, status-checked: a failing `find` must never read as an empty tier (nothing would run, green).
  perf_list="$(mktemp)"
  if ! { find packages -path '*/node_modules' -prune -o -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) -path '*/tests/perf/*' -print | sort; } >"${perf_list}"; then
    echo "❌ could not enumerate the perf test files (find or sort failed)" >&2 && rm -f "${perf_list}" && exit 1
  fi
  mapfile -t perf_files <"${perf_list}"
  rm -f "${perf_list}"
  [[ ${#perf_files[@]} -eq 0 ]] && empty_tier perf perf
  # THE PERF SCOPE (scripts/ci/perf-scope.ts, docs/standards/ci-cd "Performance Tests"): a pull request into
  # rebuild/5.0-after hands over the files its change cannot reach in FY_PERF_SKIP (one path per line). They are the ones
  # left OUT: a file this run enumerates that the scope never named runs. An entry that matches no enumerated file is
  # ignored (it only means the scope saw a file this checkout does not have); nothing here ever adds a file to a run.
  if [[ -n ${FY_PERF_SKIP:-} && -n ${FY_PERF_SKIP//[[:space:]]/} ]]; then
    declare -A perf_skip=()
    while IFS= read -r skipped; do [[ -n ${skipped} ]] && perf_skip["${skipped}"]=1; done <<<"${FY_PERF_SKIP}"
    kept=()
    for perf_file in "${perf_files[@]}"; do [[ -z ${perf_skip["${perf_file}"]:-} ]] && kept+=("${perf_file}"); done
    echo "📝 SCOPED perf run: ${#kept[@]} of ${#perf_files[@]} perf test files run ($((${#perf_files[@]} - ${#kept[@]})) skipped: out of the change's reach)" |
      tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
    if [[ ${#kept[@]} -eq 0 ]]; then
      echo "📝 SCOPED perf run: every perf test file is out of the change's reach, nothing to run" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
      exit 0
    fi
    perf_files=("${kept[@]}")
  fi
  # THE PERF PART (daily): FY_PERF_PART=<i>/<n> keeps only part i of n of the files, by measured seconds (scripts/ci/perf-split.ts part,
  # config/perf-seconds.tsv), so the daily speed check runs the tier as n jobs that each end well under 10 minutes (perf-daily.yaml `speed`). The parts
  # are every file exactly once (perf-split.test.ts); a part that cannot be computed FAILS here and never falls back to the whole tier
  # or to nothing. Unset: the whole tier, as ci.yaml's `perf` job runs it.
  if [[ -n ${FY_PERF_PART:-} ]]; then
    if ! part_list="$(bun scripts/ci/perf-split.ts part "${FY_PERF_PART}" "${FY_PERF_WEIGHTS:-config/perf-seconds.tsv}" "${perf_files[@]}")"; then
      echo "❌ FY_PERF_PART=${FY_PERF_PART} could not be split (it is <i>/<n>, 1 <= i <= n)" >&2 && exit 1
    fi
    mapfile -t part_files <<<"${part_list}"
    [[ -n ${part_list} && ${#part_files[@]} -ge 1 ]] || {
      echo "❌ perf part ${FY_PERF_PART} holds no file: more parts than files? (a part that runs nothing would be a green by omission)" >&2 && exit 1
    }
    echo "📝 PERF PART ${FY_PERF_PART}: ${#part_files[@]} of ${#perf_files[@]} perf test files run in this job" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
    perf_files=("${part_files[@]}")
  fi
  exec ./scripts/ci/perf-tier.sh "${perf_files[@]}"
fi
# THE REPOSITORY CONTRACTS ARE NOT CHECKED HERE. Pages config, the hosted relay config, macOS relevance and
# the test tiers each have a pre-commit hook, and Quick's gates part runs every hook over every file on
# every pull request and `main` push (pages-config also runs in `Build Checks`). Running them again here
# cost ~23 s in each of the ten test jobs (13.6 s of macOS relevance alone) to prove nothing about tests.

# The per-test budget, ON THE COMMAND LINE. `[test] timeout` in a bunfig is ignored by
# Bun, so a tier that needs longer than the 5-second default has to say so here. The
# unit tier deliberately keeps the default: a unit test that needs two minutes is a unit
# test that is doing something else.
timeout_flag=()
if [[ ${mode} != "unit" ]]; then
  timeout_flag=(--timeout 120000)
fi

if [[ ${mode} == "sit" ]]; then
  [[ -d dist/bin ]] && chmod -R +x dist/bin
  [[ -n ${CLI_BIN:-} ]] && chmod +x "${CLI_BIN}"
  [[ "$(tier_file_count sit)" -eq 0 ]] && empty_tier sit sit
  # THE PINNED CODEX (config/codex-pin.json): the Codex SIT tests launch it through CODEX_SIT_BINARY and used to skip, with exit 0, where it was unset.
  # In CI (and wherever CODEX_SIT_REQUIRED=1) it is installed here and a missing one is a red run, never a skip.
  if [[ -z ${CODEX_SIT_BINARY:-} && (${CI:-} == "true" || ${CODEX_SIT_REQUIRED:-} == "1") ]]; then
    CODEX_SIT_BINARY="$(bun scripts/ci/pin-codex.ts)" || { echo "❌ the pinned Codex could not be installed (scripts/ci/pin-codex.ts)" >&2 && exit 1; }
    [[ -n ${CODEX_SIT_BINARY} ]] || { echo "❌ no pinned Codex for this platform: the Codex SIT cannot run here and would skip" >&2 && exit 1; }
  fi
  [[ -n ${CODEX_SIT_BINARY:-} ]] && export CODEX_SIT_BINARY
  # `test.sh sit <a|b>` runs ONE HALF of the SIT files (CI: the jobs `SIT (a)` and `SIT (b)`, scripts/ci/sit-halves.ts deals them);
  # no half runs the whole tier in one process, as a local run does. The deal is checked here too: a file in no half is a red, never a skip.
  sit_files=()
  if [[ -n ${group} ]]; then
    sit_list="$(mktemp)"
    bun scripts/ci/sit-halves.ts "${group}" >"${sit_list}" || { echo "❌ sit half ${group}: sit-halves.ts failed" >&2 && rm -f "${sit_list}" && exit 1; }
    mapfile -t sit_files <"${sit_list}"
    rm -f "${sit_list}"
    [[ ${#sit_files[@]} -gt 0 ]] || { echo "❌ sit half ${group} holds no test files" >&2 && exit 1; }
    echo "🧪 Running sit half ${group}: ${#sit_files[@]} files..."
  else
    # THE WHOLE TIER (what ready.sh runs) never dealt halves, so a SIT file without a seconds row, or a deal out of balance, passed READY and then stopped
    # SIT (a) and (b) in the train (E1, Dec 24): check the deal here too.
    bun scripts/ci/sit-halves.ts check || { echo "❌ sit: the halves are not right (scripts/ci/sit-halves.ts check)" >&2 && exit 1; }
    echo "🧪 Running sit tests..."
  fi
  sit_rc=0
  SIT_DRIVER=binary ./scripts/test/swept.sh bun test --config=bunfig.sit.toml "${timeout_flag[@]}" "${sit_files[@]}" || sit_rc=$?
  # THE TAIL: the files that boot big daemons in the test process (sit-halves.ts ISOLATED) run EACH IN A PROCESS OF ITS OWN, after the first has ended and
  # swept.sh has removed its children and its homes from the tmpfs, so two of them never add up on a 4 GB runner (run 51437007957, exit 137; train E2 halves).
  # Every process runs, and the first red status is the one the job ends with.
  if [[ -n ${group} ]]; then
    tail_list="$(mktemp)"
    bun scripts/ci/sit-halves.ts "${group}-tail" >"${tail_list}" || { echo "❌ sit half ${group}: sit-halves.ts ${group}-tail failed" >&2 && rm -f "${tail_list}" && exit 1; }
    mapfile -t tail_files <"${tail_list}"
    rm -f "${tail_list}"
    for tail_file in "${tail_files[@]}"; do
      echo "🧪 Running sit half ${group} tail (own process): ${tail_file}"
      tail_rc=0
      SIT_DRIVER=binary ./scripts/test/swept.sh bun test --config=bunfig.sit.toml "${timeout_flag[@]}" "${tail_file}" || tail_rc=$?
      [[ ${sit_rc} -ne 0 ]] || sit_rc=${tail_rc}
    done
  fi
  [[ ${sit_rc} -eq 0 ]] || { echo "❌ sit tests failed (exit ${sit_rc})" >&2 && exit "${sit_rc}"; }
  echo "✅ sit tests passed"
  exit 0
fi

config="bunfig.${mode}.toml"
coverage_file="coverage/${mode}/lcov.info"
files=()

# A TEST GROUP (config/test-groups.json) runs one share of the tier's files, so CI can run the
# shares on parallel runners. Each test file belongs to the first group with a prefix of its path.
# A group writes its own ledger and does not judge it: only all the groups together can, which is
# the CI ledger job's `scripts/ci/coverage-ledger.sh`. Without a group the whole tier runs here
# serially and is judged here, exactly as before.
if [[ -n ${group} ]]; then
  groups="config/test-groups.json"
  # The group's files (and the changed-plugin scope's narrowing of them) are group-files.sh's.
  # group-files.sh's status is CARRIED, never inferred from its output: it exits 0 with no file only for a group the
  # scope emptied, and exits non-zero (with the reason) for everything else, a crashed filter included.
  group_list="$(mktemp)"
  group_status=0
  ./scripts/ci/group-files.sh "${mode}" "${group}" >"${group_list}" || group_status=$?
  [[ ${group_status} -ne 0 ]] && echo "❌ ${mode} test group ${group}: group-files.sh failed (exit ${group_status})" >&2 && rm -f "${group_list}" && exit "${group_status}"
  mapfile -t files <"${group_list}"
  rm -f "${group_list}"
  coverage_file="coverage/${mode}/groups/${group}/lcov.info"
  if [[ ${#files[@]} -eq 0 ]]; then
    # group-files.sh succeeded with no file: only a SCOPED unit run can do that. Leave an empty ledger and a marker, so
    # the ledger and the timings report the group as scoped out instead of missing.
    if [[ ${mode} == unit && -n ${FY_CI_SCOPE_FILE:-} ]]; then
      mkdir -p "${coverage_file%/*}"
      : >"${coverage_file}"
      echo "scoped out" >"${coverage_file%/*}/scoped-out"
      echo "📝 ${mode} test group ${group}: scoped out, nothing to run"
      exit 0
    fi
    echo "❌ ${mode} test group ${group} holds no test files" >&2 && exit 1
  fi
  # `--coverage-dir` loses to the bunfig's `coverageDir`, so the group gets a copy that names its own.
  config="coverage/${mode}/groups/${group}/bunfig.toml"
  mkdir -p "${config%/*}"
  sed "s|^coverageDir = .*|coverageDir = \"${coverage_file%/*}\"|" "bunfig.${mode}.toml" >"${config}"
  echo "🧪 ${mode} test group ${group}: ${#files[@]} files"
  # A group may run its files in more than one bun process INSIDE its one runner ("processes" in
  # config/test-groups.json). The owner's last resort for a group that cannot get under two minutes by
  # faster tests alone: no new job, every test still blocking. See run_processes below for the isolation.
  processes="$(jq -r --arg mode "${mode}" --arg group "${group}" '.[$mode][] | select(.name == $group) | .processes // 1' "${groups}")"
  # The DOM leak guard (the app's test preload) only CLEANS UP after each test: it unmounts roots, empties the body and puts back the
  # network globals. It has no failing mode, so there is nothing to switch on here; a group's "leakGuard" key is reserved and read by nothing.
  # Measured 2026-12-22: failing on a leak would turn 102 unit files red (docs/standards/testing/index.md, "The leak guard cleans up").
fi

# The integration tier starts real Chromes, and the first one on a fresh runner is slow — paid once
# here rather than inside whichever test happens to start it (see the script).
if [[ ${mode} == "int" && ${FY_CI_CHROME_WARM:-} != 1 ]]; then
  if pinned_chrome="$(bun scripts/ci/pin-chrome.ts)" && [[ -n ${pinned_chrome} ]]; then export PATH="${pinned_chrome}:${PATH}"; fi
  ./scripts/ci/warm-chrome.sh
fi

echo "🧪 Running ${mode} tests with coverage..."
rm -f "${coverage_file}"

coverage_dir="${coverage_file%/*}"
mkdir -p "${coverage_dir}"
# A TEST PROCESS THAT DIED: it ended non-zero and wrote no JUnit report, so it never reached its summary (a signal,
# the kernel's OOM killer, a crash, a stray process.exit). Before this the only line was quarantine.ts's
# "no JUnit report", and the status became its 2: on 2026-11-19 the kernel group died that way three times in
# private-files-pinned.test.ts and the log said neither the signal nor the memory. Say how it ended, the last file
# and test it printed, and what the memory cgroup counted, so the next one is diagnosable from the log alone.
# The memory cgroup's own events file (cgroup v2); FY_CI_MEMORY_EVENTS names another one, for the runner's test.
memory_events_file() {
  [[ -n ${FY_CI_MEMORY_EVENTS:-} ]] && echo "${FY_CI_MEMORY_EVENTS}" && return 0
  local cgroup
  cgroup="$(sed -n 's|^0::||p' /proc/self/cgroup 2>/dev/null || true)"
  [[ -n ${cgroup} ]] && echo "/sys/fs/cgroup${cgroup}/memory.events"
  return 0
}
# How many kills the kernel's OOM killer has made in this job's cgroup so far (nothing when it cannot be read).
oom_kill_count() {
  local file
  file="$(memory_events_file)"
  [[ -n ${file} && -r ${file} ]] && awk '$1 == "oom_kill" { print $2 }' "${file}"
  return 0
}

say_how_it_died() {
  local status=$1 log=$2 oom_before=${3:-} how
  how="exit ${status}"
  if ((status > 128 && status < 160)); then
    how="exit ${status} = signal SIG$(kill -l $((status - 128)) 2>/dev/null || echo "$((status - 128))")"
  fi
  [[ ${status} -eq 124 ]] && how="exit 124 = stall-watch.ts killed it (see STALLED or FILE TIMEOUT above)"
  {
    echo "❌ ${mode} test process died before writing its JUnit report: ${how}"
    echo "   last file it started: $(grep -a -E '\.test\.tsx?:$' "${log}" | tail -1)"
    echo "   last test it printed: $(grep -a -E '\((pass|fail|skip|todo)\)' "${log}" | tail -1 | cut -c1-300)"
    # Only what was observed: the OOM killer is named ONLY when the cgroup's oom_kill count rose while this process ran
    # (it counts every kill in the job's cgroup, the host's own included). A SIGKILL with no such rise is not claimed.
    local oom_after
    oom_after="$(oom_kill_count)"
    if [[ ${status} -eq 137 ]]; then
      if [[ -z ${oom_before} || -z ${oom_after} ]]; then
        echo "   killed by SIGKILL; whether the OOM killer did it is unknown (the cgroup's oom_kill count is unreadable)."
      elif ((oom_after > oom_before)); then
        echo "   killed by the kernel's out-of-memory killer: oom_kill rose from ${oom_before} to ${oom_after} during this process."
      else
        echo "   killed by SIGKILL (not by the OOM killer: oom_kill unchanged at ${oom_after})."
      fi
    fi
    # cgroup v2: this job's memory events and what is left.
    local events
    events="$(memory_events_file)"
    [[ -n ${events} && -r ${events} ]] &&
      echo "   memory.events (${events}): $(tr '\n' ' ' <"${events}")"
    [[ -r /proc/meminfo ]] && echo "   now: $(grep -E '^(MemTotal|MemAvailable):' /proc/meminfo | tr -s ' ' | tr '\n' ' ')"
  } >&2
}

# ONE PROCESS: the files run in one bun process, its ledger at ${coverage_file}.
run_one() {
  local run_config=$1 run_dir=$2 oom_before
  shift 2
  oom_before="$(oom_kill_count)"
  set +e
  FY_TEST_GROUP="${group}" ./scripts/test/swept.sh bun scripts/test/stall-watch.ts "${FY_TEST_STALL_SECONDS:-300}" -- bun test --config="${run_config}" "${timeout_flag[@]}" --coverage --reporter=junit --reporter-outfile="${run_dir}/junit.xml" "$@" 2>&1 | tee "${run_dir}/console.log"
  local status=${PIPESTATUS[0]}
  if [[ ${status} -ne 0 && ! -s "${run_dir}/junit.xml" ]]; then
    # Nothing to rescue without a report: keep the process's own status, never quarantine's generic 2.
    say_how_it_died "${status}" "${run_dir}/console.log" "${oom_before}"
    set -e
    return "${status}"
  fi
  ./scripts/test/swept.sh bun scripts/ci/quarantine.ts "${mode}" "${status}" "${run_config}" "${run_dir}" "${run_dir}/console.log" "${timeout_flag[@]}"
  status=$?
  set -e
  return "${status}"
}

# A FILE TIMEOUT ENDS ONE FILE, NOT THE REST OF THE RUN (integration groups). stall-watch.ts kills the whole `bun test`
# process tree when one file runs past FY_TEST_FILE_SECONDS (it cannot end one file inside a live process), and says
# `FILE TIMEOUT` with the file's name; the run's status stays 124, so the group fails, by that name. Here the files of
# that run whose header never appeared in its log are run again in a FRESH process (`<run dir>/rest-<n>`, its own JUnit
# report and LCOV, the LCOV appended to the run's), and so on until no file is left. Before this, one slow file cost
# every later file of its chunk. A STALLED run (silence) is not continued: its file is wedged, not slow, and the cause
# may be shared. Each rest run's LCOV holds only part of a package, so a timed-out group can also fail the ledger;
# it is red anyway.
run_continuing() {
  local run_config=$1 run_dir=$2
  shift 2
  local -a left=("$@")
  # `index` is local: run_chunks calls this from inside its own `index` loop.
  local status=0 attempt=0 dir=${run_dir} cfg=${run_config} index
  while :; do
    local run_status=0
    run_one "${cfg}" "${dir}" "${left[@]}" || run_status=$?
    [[ ${run_status} -ne 0 ]] && status=${run_status}
    if [[ ${run_status} -ne 124 ]] || ! grep -aq 'FILE TIMEOUT:' "${dir}/console.log"; then
      break
    fi
    # The files this run started (Bun prints `<path>.test.ts:` as it starts one), dropped from the list.
    mapfile -t left < <(awk 'NR == FNR { if (match($0, /[^ \t:]+\.test\.[cm]?[jt]sx?:$/)) started[substr($0, RSTART, RLENGTH - 1)] = 1; next }
      { path = $0; sub(/^\.\//, "", path); if (!(path in started)) print }' "${dir}/console.log" <(printf '%s\n' "${left[@]}"))
    [[ ${#left[@]} -eq 0 ]] && break
    attempt=$((attempt + 1))
    dir="${run_dir}/rest-${attempt}"
    mkdir -p "${dir}"
    cfg="${dir}/bunfig.toml"
    sed "s|^coverageDir = .*|coverageDir = \"${dir}\"|" "${run_config}" >"${cfg}"
    echo "📝 FILE TIMEOUT above: continuing with the ${#left[@]} files that had not started, in a fresh process (${dir})"
  done
  for ((index = 1; index <= attempt; index++)); do
    cat "${run_dir}/rest-${index}/lcov.info" >>"${run_dir}/lcov.info" 2>/dev/null || true
  done
  return "${status}"
}

# SEVERAL PROCESSES, each wholly isolated from the others. Every one runs under its own `swept.sh`, so
# it has its own TMPDIR, HOME and leak sweep; every test already makes its homes under TMPDIR, binds
# ports the OS chooses (scripts/validate/test-tiers.sh holds that) and keeps its tmux sockets in its own
# home, so two processes share no file, port or tmux server. Each process writes its own LCOV; the group's
# ledger is their concatenation, which coverage-ledger.sh judges per file exactly as it judges groups: a
# source file must reach 100% inside ONE process, so one package never spans two
# processes: files are split by package (scripts/test/partition-files.ts), the same on every run.
run_processes() {
  local count=$1
  shift
  local -a pids=()
  local index
  for ((index = 0; index < count; index++)); do
    local part_dir="${coverage_dir}/process-${index}"
    mkdir -p "${part_dir}"
    local part_config="${part_dir}/bunfig.toml"
    sed "s|^coverageDir = .*|coverageDir = \"${part_dir}\"|" "${config}" >"${part_config}"
    local -a part_files=()
    mapfile -t part_files < <(bun scripts/test/partition-files.ts "${count}" "$@" | awk -v share="${index}" '$1 == share { print $2 }')
    echo "🧪 process ${index}: ${#part_files[@]} files"
    run_one "${part_config}" "${part_dir}" "${part_files[@]}" >"${part_dir}/process.log" 2>&1 &
    pids+=($!)
  done
  local status=0
  for ((index = 0; index < count; index++)); do
    wait "${pids[index]}" || status=$?
    # Under parallel.sh this stdout is a part's log FILE (no EAGAIN there); a write error must still never decide the
    # exit, which is the processes' own.
    echo "──── process ${index} ────" || true
    cat "${coverage_dir}/process-${index}/process.log" || true
  done
  cat "${coverage_dir}"/process-*/lcov.info >"${coverage_file}" 2>/dev/null || true
  return "${status}"
}

# CHUNKS, ONE AFTER ANOTHER (integration groups): the files run as several FRESH bun processes in a row, each at most
# FY_TEST_CHUNK_FILES files (default 40, 0 = one process), a package kept whole (scripts/test/chunk-files.ts says why).
# Each chunk frees its runner heap and its shared Chromium when it ends, and an OOM kill or a FILE TIMEOUT ends only that
# chunk: the group's later chunks still run (run 47517863279 lost the rest of shard-4 to one OOM kill). Output goes
# straight to the group's log, so every file keeps its ::group:: header for nightly-int-verdict.sh. The group's ledger is
# the chunks' LCOVs together, judged per file exactly as run_processes' are.
run_chunks() {
  local -a chunk_of=()
  # Status-checked through a file (`mapfile < <(...)` drops it), and the count must match: an empty list here would hand
  # `bun test` no file at all, which runs EVERY test.
  local list
  list="$(mktemp)"
  if ! bun scripts/test/chunk-files.ts "${chunk_files}" "$@" >"${list}" || [[ "$(wc -l <"${list}")" -ne $# ]]; then
    echo "❌ chunk-files.ts did not place every one of the $# files in a chunk" >&2 && rm -f "${list}" && return 1
  fi
  mapfile -t chunk_of <"${list}"
  rm -f "${list}"
  local count
  count="$(printf '%s\n' "${chunk_of[@]}" | awk 'END { print $1 + 1 }')"
  local status=0 index
  for ((index = 0; index < count; index++)); do
    local chunk_dir="${coverage_dir}/chunk-${index}"
    mkdir -p "${chunk_dir}"
    local chunk_config="${chunk_dir}/bunfig.toml"
    sed "s|^coverageDir = .*|coverageDir = \"${chunk_dir}\"|" "${config}" >"${chunk_config}"
    local -a chunk_list=()
    mapfile -t chunk_list < <(printf '%s\n' "${chunk_of[@]}" | awk -v chunk="${index}" '$1 == chunk { print $2 }')
    echo "🧪 chunk $((index + 1)) of ${count}: ${#chunk_list[@]} files, a fresh process"
    local started=${SECONDS} chunk_status=0
    run_continuing "${chunk_config}" "${chunk_dir}" "${chunk_list[@]}" || chunk_status=$?
    [[ ${chunk_status} -ne 0 ]] && status=${chunk_status}
    # One line per chunk, whatever happened to it: the run's record of every chunk's end.
    echo "📝 chunk $((index + 1)) of ${count}: exit ${chunk_status}, $((SECONDS - started))s, ${#chunk_list[@]} files"
  done
  cat "${coverage_dir}"/chunk-*/lcov.info >"${coverage_file}" 2>/dev/null || true
  return "${status}"
}
chunk_files=0
[[ ${mode} == "int" && -n ${group} ]] && chunk_files="${FY_TEST_CHUNK_FILES:-40}"
[[ ${chunk_files} =~ ^[0-9]+$ ]] || { echo "❌ FY_TEST_CHUNK_FILES must be a whole number (0 = one process)" >&2 && exit 2; }

set +e
# `swept.sh` gives each run its own TMPDIR and FERRETRY_TEST=1, and fails it if a tmux server outlives
# it — see the script. The quarantine rerun below is a second run, so it is swept on its own.
# `stall-watch.ts` kills a run that has printed nothing for FY_TEST_STALL_SECONDS — over twice the
# per-test budget, so only a wedged test or a run that will not exit — and says which threads and
# processes it held; a test whose main thread is stuck cannot fire its own timeout. See the script.
# A red run whose every failure is a quarantined flake reruns those files once, and its exit is the
# run's from here on: 0 when green or rescued, the original status otherwise — see the script.
if [[ ${processes:-1} -gt 1 ]]; then
  run_processes "${processes}" "${files[@]}"
elif [[ ${chunk_files} -gt 0 && ${#files[@]} -gt ${chunk_files} ]]; then
  run_chunks "${files[@]}"
elif [[ ${chunk_files} -gt 0 ]]; then
  run_continuing "${config}" "${coverage_dir}" "${files[@]}"
else
  run_one "${config}" "${coverage_dir}" "${files[@]}"
fi
test_status=$?
set -e

if [[ -n ${group} ]]; then
  # Present but possibly EMPTY: a group whose suites load no in-scope source has nothing to report.
  [[ ! -f ${coverage_file} ]] && echo "❌ No coverage artifact found at ${coverage_file}" >&2 && exit 1
  echo "✅ ${mode} test group ${group} wrote its ledger: ${coverage_file} (judged with the other groups' by scripts/ci/coverage-ledger.sh)"
else
  ./scripts/ci/coverage-ledger.sh "${mode}" "${coverage_file}"
fi
[[ ${test_status} -ne 0 ]] && echo "❌ ${mode} tests failed (exit ${test_status})" >&2 && exit "${test_status}"
echo "✅ ${mode} tests passed"
