#!/usr/bin/env bash
set -euo pipefail

# THE PERF TIER'S RUNNER and its verdict policy (lead ruling 2026-11-16: perf noise is 2.7x between runs of
# identical code - 52 perf jobs, same tests 618-2273 ms, suite wall 121-327 s - so a budget cannot gate a pull request).
#
#   pull request  (FY_PERF_REPORT_ONLY=true)  REPORT ONLY. Runs the tier, prints and summarises every test that went
#                 over budget with its time, writes `perf-failed: <files>`, and exits 0: the result is shown, it
#                 never fails the job, so it never fails Full CI. Budgets are not raised.
#   anything else (push to main)              BLOCKING, with ONE automatic re-run of just the failing FILES, one
#                 process per file. A file that passes on the re-run passes; a file that fails again fails the job.
#                 Both attempts' times are printed, and `perf-failed: <files>` names the files that failed twice, so
#                 a file failing twice in a row on main is visible to whoever reads the summary. No bot, no issue.
#
# Usage: perf-tier.sh <test-file>...   (paths relative to the repository root, as test.sh enumerates them)
# Env:   FY_CI_PERF_PARALLEL   processes for the first attempt (default 1)
#        FY_PERF_REPORT_ONLY   `true` on a pull request; anything else blocks
#        FY_PERF_RUN_FILES     the executable that runs one process (default scripts/ci/perf-run-files.sh)
#        FY_PERF_RERUN_SECONDS the blocking re-run phase's time budget (default 0 = none): a failing file not yet started when it is
#                              spent is NOT re-run and stays failed, named "not re-run (out of time)" - the job ends with a verdict
#                              and the names instead of being cancelled by its cap with neither; a re-run that starts inside the budget gets
#                              what is left of it (30 s at least, the file cap at most) as its own per-file cap
#        FY_PERF_OUT           where the reports go (default coverage/perf, the uploaded artifact)
files=("$@")
[[ ${#files[@]} -ge 1 ]] || { echo "❌ usage: $0 <test-file>..." >&2 && exit 2; }
processes=${FY_CI_PERF_PARALLEL:-1}
[[ ${processes} =~ ^[1-9][0-9]*$ ]] || { echo "❌ FY_CI_PERF_PARALLEL must be a positive integer" >&2 && exit 2; }
[[ ${processes} -gt ${#files[@]} ]] && processes=${#files[@]}
report_only=false
[[ ${FY_PERF_REPORT_ONLY:-false} == true ]] && report_only=true
runner="${FY_PERF_RUN_FILES:-./scripts/ci/perf-run-files.sh}"
out="${FY_PERF_OUT:-coverage/perf}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
junit() { bun scripts/ci/perf-junit.ts "$@"; }

# `say` also writes ${out}/summary.md: it is in the uploaded artifact, so perf-daily.sh reads the numbers of a red day from it.
say() { printf '%s\n' "$*" | tee -a "${summary}" "${out}/summary.md"; }

rm -rf "${out}"
mkdir -p "${out}"
echo "🧪 Running ${#files[@]} perf test files in ${processes} process(es)..."
pids=()
# THE SPLIT is by measured seconds (scripts/ci/perf-split.ts, weights in config/perf-seconds.tsv), so the processes end
# together: by file count it was 708 s against 354 s on a real run. A split that fails or loses a file is never used (a
# file dropped from the split would pass by omission): every file is assigned exactly once or the split is round-robin.
for ((index = 0; index < processes; index++)); do
  mkdir -p "${out}/attempt-1/process-${index}"
  : >"${out}/attempt-1/process-${index}/files.txt"
done
assigned=0
if split="$(bun scripts/ci/perf-split.ts split "${processes}" "${FY_PERF_WEIGHTS:-config/perf-seconds.tsv}" "${files[@]}")"; then
  while IFS=$'\t' read -r index file; do
    [[ ${index} =~ ^[0-9]+$ && ${index} -lt ${processes} ]] || continue
    printf './%s\n' "${file}" >>"${out}/attempt-1/process-${index}/files.txt"
    assigned=$((assigned + 1))
  done <<<"${split}"
fi
if [[ ${assigned} -ne ${#files[@]} ]]; then
  echo "⚠ perf: the split by seconds did not assign all ${#files[@]} files (${assigned}); splitting round-robin" >&2
  for ((index = 0; index < processes; index++)); do : >"${out}/attempt-1/process-${index}/files.txt"; done
  for ((file = 0; file < ${#files[@]}; file++)); do
    printf './%s\n' "${files[file]}" >>"${out}/attempt-1/process-$((file % processes))/files.txt"
  done
fi
for ((index = 0; index < processes; index++)); do
  dir="${out}/attempt-1/process-${index}"
  mapfile -t share <"${dir}/files.txt"
  (
    set +e
    "${runner}" "${dir}" "${share[@]}"
  ) &
  pids+=("$!")
done
failed_files=()
failed_tests=0
for ((index = 0; index < processes; index++)); do
  dir="${out}/attempt-1/process-${index}"
  status=0
  wait "${pids[index]}" || status=$?
  echo "──── perf process ${index} ────"
  cat "${dir}/console.log" 2>/dev/null || true
  [[ ${status} -eq 0 ]] && continue
  # Which files failed: the ones a failed test names. A process that failed with no failed test named (a crash, a
  # stall kill, a file that did not load, no report) fails its WHOLE share - never a pass by omission.
  named="$(junit failed "${dir}/junit.xml")" || named=""
  if [[ -n ${named} ]]; then
    failed_tests=$((failed_tests + $(wc -l <<<"${named}")))
    while IFS= read -r name; do failed_files+=("${name}"); done < <(cut -f1 <<<"${named}" | sort -u)
    # A file of this share that reported no test at all (it failed to load) is named by no failed test: without this
    # it would pass by omission beside a file that did name itself. Retry it with the rest.
    reported="$(junit reported "${dir}/junit.xml")" || reported=""
    while IFS= read -r name; do
      name="${name#./}"
      if ! grep -qxF -- "${name}" <<<"${reported}"; then
        failed_files+=("${name}")
        failed_tests=$((failed_tests + 1))
      fi
    done <"${dir}/files.txt"
  else
    failed_tests=$((failed_tests + $(wc -l <"${dir}/files.txt")))
    while IFS= read -r name; do failed_files+=("${name#./}"); done <"${dir}/files.txt"
  fi
done

# p99 is REPORTED, never blocking (docs/standards/testing/index.md, "What blocks, on a train"): the shared helper
# (packages/std/testing/gaps.ts) prints one `perf-warn: <test file>:<line>: p99 X ms over budget Y ms (...)` line when a
# p99 is over its budget. They are collected here, once, so a trend is one grep over the job summary; they never change the verdict.
warnings() {
  local lines count
  lines="$(cat "${out}"/attempt-1/process-*/console.log 2>/dev/null | grep -E '^perf-warn: ' | sort -u || true)"
  [[ -n ${lines} ]] || return 0
  count="$(wc -l <<<"${lines}")"
  say ""
  say "perf-warn: ${count} p99 over budget (reported, not blocking)"
  while IFS= read -r line; do say "- ${line}"; done <<<"${lines}"
}

slowest() {
  say ""
  say "Slowest perf tests (attempt 1):"
  junit slowest 10 "${out}"/attempt-1/process-*/junit.xml | while IFS=$'\t' read -r ms file name; do
    say "- ${ms} ms  ${file}: ${name}"
  done
}

if [[ ${#failed_files[@]} -eq 0 ]]; then
  say "✅ perf: all ${#files[@]} files within budget"
  warnings
  slowest
  exit 0
fi

mapfile -t failed_files < <(printf '%s\n' "${failed_files[@]}" | sort -u)
say "### Performance Tests: ${failed_tests} over budget in ${#failed_files[@]} file(s)"
for index in "${!failed_files[@]}"; do
  file="${failed_files[index]}"
  say "- ${file}"
  junit times "${file}" "${out}"/attempt-1/process-*/junit.xml | while IFS=$'\t' read -r ms verdict name; do
    # An `if`, not `[[ ]] && say`: that form returns 1 when the LAST test of the file passed, and pipefail + errexit
    # would kill the script mid-summary.
    if [[ ${verdict} == FAIL ]]; then say "    attempt 1: ${ms} ms FAIL  ${name}"; fi
  done
done

if [[ ${report_only} == true ]]; then
  say "⚠ perf: ${failed_tests} over budget (report-only on PRs)"
  say "perf-failed: ${failed_files[*]}"
  warnings
  echo "::warning title=Performance Tests (report-only on PRs)::${failed_tests} over budget in ${#failed_files[@]} file(s): ${failed_files[*]}"
  slowest
  exit 0
fi

# WHY a file failed, for the day's issue (scripts/ci/perf-daily.sh): the `(fail)`, `Expected` and `Received` lines of its console output.
# `failure_lines` filters stdin; `file_section <file> <console.log>...` is one file's share of a process log (between its ▶ and ■ lines).
failure_lines() { { grep -E '^\(fail\)|^[[:space:]]*(Expected|Received)' | head -n 12; } || true; }
file_section() {
  local file=$1
  shift
  awk -v tail=": ${file}" 'index($0, "▶ perf ") == 1 && substr($0, length($0) - length(tail) + 1) == tail { on = 1; next } index($0, "■ perf ") == 1 { on = 0 } on' "$@" 2>/dev/null || true
}

# BLOCKING: one re-run of just the failing files, one process per file (nothing else on the runner while it is timed).
say "↻ perf: re-running ${#failed_files[@]} failing file(s) once, one process each"
twice=()
flaked=()
rerun_budget="${FY_PERF_RERUN_SECONDS:-0}"
[[ ${rerun_budget} =~ ^[0-9]+$ ]] || { echo "❌ FY_PERF_RERUN_SECONDS must be a whole number of seconds (0 = no budget)" >&2 && exit 2; }
rerun_started="$(date +%s)"
declare -A rerun_log=()
for index in "${!failed_files[@]}"; do
  file="${failed_files[index]}"
  # A file the first attempt KILLED (exit 124: stalled, or over its cap) is not run again: a second try spends the cap again to learn
  # the same thing. It stays failed and is named.
  if awk -F'\t' -v f="${file}" '$3 == f && $1 == 124 { found = 1 } END { exit !found }' "${out}"/attempt-1/process-*/exits.tsv 2>/dev/null; then
    say "- ${file}: NOT re-run (its first attempt was KILLED at the stall/file cap: a second try would spend the cap again); it stays failed"
    twice+=("${file}")
    continue
  fi
  rerun_cap="${FY_PERF_FILE_SECONDS:-420}"
  if [[ ${rerun_budget} -gt 0 ]]; then
    left=$((rerun_budget - ($(date +%s) - rerun_started)))
    if [[ ${left} -le 0 ]]; then
      say "- ${file}: NOT re-run (out of time: the re-run budget of ${rerun_budget} s is spent); it stays failed"
      twice+=("${file}")
      continue
    fi
    # A re-run that starts inside the budget may not outlive it by much: its per-file cap is what is left (at least 30 s, at most the file cap).
    [[ ${left} -lt 30 ]] && left=30
    [[ ${rerun_cap} -eq 0 || ${left} -lt ${rerun_cap} ]] && rerun_cap="${left}"
  fi
  dir="${out}/attempt-2/file-${index}"
  mkdir -p "${dir}"
  status=0
  FY_PERF_FILE_SECONDS="${rerun_cap}" "${runner}" "${dir}" "./${file}" || status=$?
  echo "──── perf re-run: ${file} ────"
  cat "${dir}/console.log" 2>/dev/null || true
  rerun_log["${file}"]="${dir}/console.log"
  say "- ${file}: re-run $([[ ${status} -eq 0 ]] && echo 'PASSED' || echo "FAILED (exit ${status})")"
  junit times "${file}" "${dir}/junit.xml" | while IFS=$'\t' read -r ms verdict name; do
    say "    attempt 2: ${ms} ms ${verdict}  ${name}"
  done
  if [[ ${status} -eq 0 ]]; then flaked+=("${file}"); else twice+=("${file}"); fi
done

# Under each file that failed twice (or was not re-run): why, from the attempt-2 console output (attempt-1's when there was no second).
for file in "${twice[@]}"; do
  if [[ -n ${rerun_log["${file}"]:-} ]]; then
    source_name="attempt 2"
    lines="$(failure_lines <"${rerun_log["${file}"]}")"
  else
    source_name="attempt 1"
    lines="$(file_section "${file}" "${out}"/attempt-1/process-*/console.log | failure_lines)"
  fi
  [[ -n ${lines} ]] || continue
  say "- ${file}: why it failed (${source_name}):"
  while IFS= read -r line; do say "    ${line}"; done <<<"${lines}"
done

warnings
[[ ${#flaked[@]} -gt 0 ]] && say "perf-flaked (failed once, passed on the re-run): ${flaked[*]}"
slowest
if [[ ${#twice[@]} -gt 0 ]]; then
  say "perf-failed: ${twice[*]}"
  echo "::error title=Performance Tests::failed, twice or not re-run (see the summary), on main: ${twice[*]}" >&2
  echo "❌ perf tests failed (twice, or not re-run: the summary says which): ${twice[*]}" >&2
  exit 1
fi
say "✅ perf tests passed (after one re-run of ${#flaked[@]} file(s))"
