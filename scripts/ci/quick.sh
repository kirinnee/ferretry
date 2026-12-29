#!/usr/bin/env bash
set -euo pipefail

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

# The orchestration invokes this mode for each part. Tests keep the parent's priority;
# formatting, gates and builds yield CPU to them without changing any test budget.
if [[ ${1:-} == --part ]]; then
  part=${2:?quick part required}
  [[ ${part} == unit-* ]] && exec ./scripts/ci/quick-part.sh "${part}"
  exec nice -n 10 ./scripts/ci/quick-part.sh "${part}"
fi

# THE TWO JOBS OF THE QUICK SET (.github/workflows/ci.yaml): `quick.sh --job <a|b>` runs the test parts config/test-groups.json gives
# that job (its unit groups and its `scripts` parts) side by side on its own 8x16 runner and judges nothing; `quick.sh --judge` then
# reads both jobs' uploaded coverage and runs the ledger, the guarantee proof and the parity ticks over EVERY part. With neither
# flag (a local run) one run does all of it, as before.
only_job=""
judge_only=0
if [[ ${1:-} == --job ]]; then
  only_job=${2:?usage: quick.sh --job <a|b>}
  [[ ${only_job} =~ ^[a-z]$ ]] || { echo "❌ quick.sh --job takes one lower-case letter, got ${only_job}" >&2 && exit 2; }
elif [[ ${1:-} == --judge ]]; then
  judge_only=1
fi

# THE STATIC PARTS IN TWO LEGS (.github/workflows/ci.yaml `static`, matrix `part: [a, b]`; scripts/ci/static-split.test.ts holds the
# lists below to the workflow). Leg a = typecheck, then build, then guards, one at a time (tsc alone: the only leg that mounts the tsc cache; guards opens the
# whole tree's TypeScript program and timed out at 180 s, with one OOM kill, on a 4x8: first CI run, 2026-12-23); leg b = format and gates in a pool. `--static --list` prints one line per leg (`<leg>: <parts>`) and nothing else: no install, no run.
# Every part is in exactly one leg; the legs together are the list `--static` ran before the split (format gates typecheck build guards).
static_a_pool=()
static_a_alone=(typecheck build guards)
static_b_pool=(format gates)
static_b_alone=()
# The names on one line, single-spaced even when a pool is empty (leg a has none).
join_parts() {
  local IFS=" "
  echo "$*"
}
if [[ ${1:-} == --static && ${2:-} == --list ]]; then
  echo "a: $(join_parts "${static_a_pool[@]}" "${static_a_alone[@]}")"
  echo "b: $(join_parts "${static_b_pool[@]}" "${static_b_alone[@]}")"
  exit 0
fi

# FY_CI_QUICK_DRY_RUN=1 decides the scope and prints what this run WOULD run, then stops: no install, no test, no gate.
dry_run=0
[[ ${FY_CI_QUICK_DRY_RUN:-} == 1 ]] && dry_run=1

# One install before the children. The caller enters the dev shell (including hooks) once.
[[ ${dry_run} == 1 ]] || ./scripts/ci/setup.sh
export FY_CI_SETUP_DONE=1
export FY_CI_QUICK_GATES=1
# One spelling of the incremental tsc cache directory: the one the workflow's cache action mounts
# (`~/.cache/ferretry-tsc`), derived from ${HOME}. Main deletes it first, so main always re-seeds the
# cache pull requests read from a clean, non-incremental proof. A local run keeps no cache.
if [[ ${CI:-} == true ]]; then
  export FY_TSC_CACHE_DIR="${HOME}/.cache/ferretry-tsc"
  # Empty it rather than remove it: the cache action may have mounted the directory itself.
  if [[ ${FY_CI_MAIN:-} == 1 && -d ${FY_TSC_CACHE_DIR} ]]; then
    find "${FY_TSC_CACHE_DIR}" -mindepth 1 -delete || true
  fi
fi
printf 'Quick cache action hit: %s\n' "${FY_CI_CACHE_HIT:-unknown (no cache action output)}" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"

limit=${FY_CI_QUICK_PARALLEL:-2}
[[ ${limit} =~ ^[1-9][0-9]*$ ]] || {
  echo "❌ FY_CI_QUICK_PARALLEL must be a positive integer" >&2
  exit 2
}
# A laptop or a shared agent box runs at most FY_CI_LOCAL_CAP (default 2) parts at once; CI and the 32-vCPU test servers (FY_CI_LOCAL_CAP=8) run what FY_CI_QUICK_PARALLEL asks.
local_cap=${FY_CI_LOCAL_CAP:-2}
[[ ${CI:-} != true && ${limit} -gt ${local_cap} ]] && limit=${local_cap}

# THE STATIC PARTS - formatting, every pre-commit gate (typecheck included) and the build checks - judge the whole
# tree whatever the scope, and none of them reads a test result. CI runs them as their own job (`Static Checks`,
# `quick.sh --static`) BESIDE the unit tier instead of after it: on one runner they waited ~13 min for the tests and
# then added ~105 s. Unscoped, on every event Quick runs. `quick.sh` alone (a local run) runs both halves in turn.
# `typecheck` (the pre-commit typecheck hook: tsc, 11.7 GB with --checkers 2, 14.6 GB with its default 4), `build` and `guards` (config/static-tests.txt) run AFTER the pool, one at a time: guards opens the whole tree's
# TypeScript program and build bundles the app, and beside the typecheck gate's tsc each got tsc OOM-killed on the
# 8x16 (PR 1730 run 43860826531; trains 16 and 17, run 50938113692). All always run; none waits for another to pass.
# `--static` alone (a local run, or a leg-less caller) runs both legs in turn: the pool first, then the alone parts, in the old order.
static_parts=("${static_a_pool[@]}" "${static_b_pool[@]}")
static_alone=("${static_a_alone[@]}" "${static_b_alone[@]}")
# run_static [a|b]: one leg, or (no argument) the whole list. Each directory keeps its own results.tsv; an empty pool is not run.
run_static() {
  local leg=${1:-} status=0
  local -a pool alone
  case "${leg}" in
  a) pool=("${static_a_pool[@]}") alone=("${static_a_alone[@]}") ;;
  b) pool=("${static_b_pool[@]}") alone=("${static_b_alone[@]}") ;;
  *) pool=("${static_parts[@]}") alone=("${static_alone[@]}") ;;
  esac
  if [[ ${#pool[@]} -gt 0 ]]; then
    ./scripts/ci/parallel.sh coverage/ci/quick/static "${limit}" ./scripts/ci/quick.sh --part -- "${pool[@]}" || status=1
  fi
  if [[ ${#alone[@]} -gt 0 ]]; then
    ./scripts/ci/parallel.sh coverage/ci/quick/static/guards 1 ./scripts/ci/quick.sh --part -- "${alone[@]}" || status=1
  fi
  return "${status}"
}
if [[ ${1:-} == --static ]]; then
  static_leg=""
  if [[ ${2:-} == --job ]]; then
    static_leg=${3:?usage: quick.sh --static [--job <a|b>]}
    [[ ${static_leg} == a || ${static_leg} == b ]] || { echo "❌ quick.sh --static --job takes a or b, got ${static_leg}" >&2 && exit 2; }
  elif [[ -n ${2:-} ]]; then
    echo "❌ quick.sh --static takes --list or --job <a|b>, got ${2}" >&2 && exit 2
  fi
  if [[ ${dry_run} == 1 ]]; then
    case "${static_leg}" in
    a) echo "DRY RUN static parts: $(join_parts "${static_a_pool[@]}" "${static_a_alone[@]}")" ;;
    b) echo "DRY RUN static parts: $(join_parts "${static_b_pool[@]}" "${static_b_alone[@]}")" ;;
    *) echo "DRY RUN static parts: $(join_parts "${static_parts[@]}" "${static_alone[@]}")" ;;
    esac
    exit 0
  fi
  # What the programs themselves hold at most while the leg runs, for static-report.sh. It ends with this shell; it judges nothing.
  rm -f coverage/ci/quick/own-memory.tsv
  ./scripts/ci/own-memory.sh coverage/ci/quick/own-memory.tsv "$$" >/dev/null 2>&1 &
  run_static "${static_leg}"
  exit $?
fi

# THE CHANGED-PLUGIN SCOPE (scripts/ci/scope.ts, docs/standards/ci-cd "Changed-plugin scope"): a pull request into
# rebuild/5.0-after that only touches plugin packages runs those plugins, what depends on them and the platform
# packages' tests. Every other run (a push, main, another base, the full-ci label, any file outside the plugins, any
# doubt) is FULL and unchanged. The decision is printed here, at the top, and in the step summary. `scope.ts decide`
# never fails: whatever goes wrong it writes FULL.
# THE DECLARATION GATE runs first on EVERY run, scoped or not, before anything is filtered: a `// scope-deps:` line that
# names nothing that exists is a failure, never a warning (a bogus declaration would pretend to be an input).
bun scripts/ci/scope.ts check || {
  echo "❌ a scope-deps declaration is wrong (see above); fix it or remove it" >&2
  exit 1
}
scope_file=coverage/ci/scope.json
rm -f "${scope_file}"
bun scripts/ci/scope.ts decide "${scope_file}" || {
  echo "CI scope: FULL - scope.ts crashed. Every unit test runs." | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  rm -f "${scope_file}"
}
scope_mode="$(jq -r '.mode' "${scope_file}" 2>/dev/null || true)"
if [[ ${scope_mode} == scoped ]]; then
  # Exported so every part (unit test group, ledger) reads the same decision.
  export FY_CI_SCOPE_FILE="${PWD}/${scope_file}"
else
  scope_mode=full
  unset FY_CI_SCOPE_FILE
fi

# THE UNIT TIER RUNS AS SEVERAL GROUPS SIDE BY SIDE (config/test-groups.json, longest first): each group is one bun
# process with its own ledger, judged together below. One group of all 3,398 files took 794 s on one core of the 8x16;
# the groups split it by package and the kernel group (~260 s) is the floor. The repository tooling's own tests
# (`scripts`) are one more part in the same pool, because the guarantee proof below reads their JUnit report.
mapfile -t groups < <(jq -r '.unit[].name | "unit-" + .' config/test-groups.json)
# The parts THIS run runs: every unit group and every scripts part, or (--job) just that job's. The judge below always reads all of them.
mapfile -t test_parts < <(jq -r --arg job "${only_job}" '((.unit[] | select($job == "" or .job == $job) | "unit-" + .name), (.scripts[] | select($job == "" or .job == $job) | .name))' config/test-groups.json)
[[ ${judge_only} == 1 || ${#test_parts[@]} -gt 0 ]] || { echo "❌ config/test-groups.json gives quick job ${only_job} no part" >&2 && exit 1; }
[[ ${judge_only} == 1 ]] || rm -rf coverage/unit/groups
status=0

# The always-run proofs: whatever the scope, these judge the whole repository. Only the PASS proof of the test-owned
# rows needs every unit test's report, so a scoped run proves those rows by EXISTENCE and says so.
if [[ ${scope_mode} == scoped ]]; then
  guarantee_args=(--strict --tier unit --existence-only)
  guarantee_note="guarantees: SCOPED run - rows are proved by test EXISTENCE only (--existence-only); the unit tests of skipped plugins did not run, so their PASS is not proved here"
  ledger_note="coverage ledger: SCOPED - judges the platform packages and the selected plugins only, NOT the complete unit production ledger"
else
  guarantee_args=(--strict --tier unit --results coverage/unit --results coverage/scripts)
  guarantee_note="guarantees: FULL run - every kept row's test must exist and have PASSED"
  ledger_note="coverage ledger: complete unit production ledger"
fi
if [[ ${dry_run} == 1 ]]; then
  # What this run would do, from the SAME variables the real run uses.
  # The files test.sh would run, from the same script it asks.
  planned=()
  for group in "${groups[@]}"; do
    mapfile -t group_files < <(./scripts/ci/group-files.sh unit "${group#unit-}" 2>/dev/null)
    planned+=("${group_files[@]}")
  done
  echo "DRY RUN scope mode: ${scope_mode}"
  echo "DRY RUN unit groups: ${groups[*]#unit-}"
  echo "DRY RUN unit test files: ${#planned[@]}"
  printf 'DRY RUN unit file %s\n' "${planned[@]}"
  echo "DRY RUN always-run parts: ${static_parts[*]} ${static_alone[*]} $(jq -r '[.scripts[].name] | join(" ")' config/test-groups.json)"
  echo "DRY RUN ${guarantee_note}"
  echo "DRY RUN ${ledger_note}"
  echo "DRY RUN check.ts guarantees ${guarantee_args[*]}"
  exit 0
fi
# The static parts are NOT in this pool: in CI they are their own job (above), and a test's timing budget is never raised
# to make room for them. Locally (`quick.sh` with no flag) they run after the tests, as before.
if [[ ${judge_only} != 1 ]]; then
  ./scripts/ci/parallel.sh coverage/ci/quick "${limit}" ./scripts/ci/quick.sh --part -- "${test_parts[@]}" || status=1
fi
# A job runs its parts and stops: the judgement needs every part's report, which only the judge has. One thing is done HERE first: the second
# look at a slow file (scripts/ci/slow-files.ts record) happens on the machine and in the setup that ran the file, and rides in the folder this
# job uploads (coverage/ci/quick/slow-alone-<job>.tsv); the judge only reads it. It exits 0 unless it cannot write.
if [[ -n ${only_job} ]]; then
  mkdir -p coverage/ci/quick
  mapfile -t job_slow_reports < <(find coverage/unit coverage/scripts -name junit.xml 2>/dev/null | sort)
  if [[ ${#job_slow_reports[@]} -gt 0 ]]; then
    bun scripts/ci/slow-files.ts record --out="coverage/ci/quick/slow-alone-${only_job}.tsv" "${job_slow_reports[@]}" || status=1
  fi
  exit "${status}"
fi
mkdir -p coverage/ci/quick
bun scripts/ci/unit-timings.ts || status=1
# THE 30-SECOND FILE GATE over this run's own JUnit reports: a new file the committed table has never measured is caught on its first slow run.
# The judge job runs no test, so it reads the second looks the shards recorded (--recorded: a file over its line with no record is red); a local
# run ran the tests itself and looks again in the same command.
slow_args=()
if [[ ${judge_only} == 1 ]]; then
  slow_args=(--recorded)
  mapfile -t slow_looks < <(find coverage/ci/quick -name 'slow-alone-*.tsv' 2>/dev/null | sort)
  for look in "${slow_looks[@]}"; do slow_args+=("--alone=${look}"); done
fi
mapfile -t slow_reports < <(find coverage/unit coverage/scripts -name junit.xml 2>/dev/null | sort)
if [[ ${#slow_reports[@]} -gt 0 ]]; then bun scripts/ci/slow-files.ts junit "${slow_args[@]}" "${slow_reports[@]}" || status=1; fi
# The list of unit files that still use a real process, server or wait only shrinks (the guard itself is a preload of bunfig.unit.toml).
bun scripts/ci/unit-real-allow.ts || status=1
# Judge even a red run: a missing group or uncovered source is reported alongside test failures.
./scripts/ci/coverage-ledger.sh unit --groups coverage/unit/groups || status=1
if [[ ${FY_CI_STATIC_JOB:-} != 1 ]]; then
  run_static || status=1
fi
# THE GUARANTEE PROOF (redesign §10.5): every kept Appendix D row has a test named with its id AND that test passed in the
# unit tier's JUnit reports (the unit groups, and the repository tooling's own `scripts` part). Judged after every part, so a
# red run still reports it, and ANY default-mode finding fails the job. `--tier unit` leaves the rows tested only in the
# integration tier to the integration job (scripts/ci/integration.sh), which judges them from its own report.
# STRICT MODE is required (the count reached 0, merge-bar line 1): `--strict` also checks the rows of the packages still
# pending, which were skipped by design until then, and check.ts passes it to `guarantee-owner` too (enforcer symbols
# and the owner's own suite). integration.sh judges its own tier the same way.
echo "📝 ${guarantee_note}" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
bun scripts/gen/check.ts guarantees "${guarantee_args[@]}" || status=1
exit "${status}"
