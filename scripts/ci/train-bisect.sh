#!/usr/bin/env bash
set -euo pipefail

# THE TARGETED RE-RUN (.github/workflows/train-bisect.yaml): run ONLY the named test files of one tier, once, on the
# tree that is checked out, and say which of them passed. It is how the merge-train cutter asks "does this failing
# file also fail on the base?" and "does it fail on the base plus the first k members?" for ~15 unit-minutes
# instead of re-running the full set (docs/standards/ci-cd/index.md, "Targeted re-run").
#
# What it does NOT do, on purpose: no coverage and no ledger (the files are a slice, a ledger of a slice is
# meaningless), no quarantine rerun (a flaky file must read red here: the cutter decides what a red means), no
# group, no scope, no status post. The tier's own environment, per-test budget, sweep and stall watchdog are the
# ones `scripts/ci/test.sh` gives it.
#
# Usage: train-bisect.sh <unit|int>
# Env:   FY_BISECT_FILES  the files, one repository-relative path a line (never a shell word: read, not evaluated)
#        FY_BISECT_OUT    where the plan, the report and result.json go (default coverage/train-bisect, the artifact)
# Exit:  0 every file that ran passed; 1 a file failed or the process did; 2 the list was refused; 3 none of the files
#        exists in this tree (a file a pull request added is absent on the base: that is an answer, not a pass).
tier="${1:-}"
[[ ${tier} == "unit" || ${tier} == "int" ]] || { echo "❌ usage: $0 <unit|int>" >&2 && exit 2; }

# Tests run offline, exactly as scripts/ci/test.sh runs them.
export FY_MODEL_CATALOG="${FY_MODEL_CATALOG:-off}"
export FY_LOCAL_MODELS="${FY_LOCAL_MODELS:-off}"
export FY_RELAY_DIRECTORY_ORIGIN="${FY_RELAY_DIRECTORY_ORIGIN:-off}"
export FY_UPDATE_CHECK="${FY_UPDATE_CHECK:-off}"

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"
out="${FY_BISECT_OUT:-coverage/train-bisect}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
rm -rf "${out}"
mkdir -p "${out}"

# 1. THE PLAN, before anything is installed: a refused list costs seconds. The list is written to a file and parsed by
#    train-bisect.ts; nothing in it is ever a shell word.
printf '%s\n' "${FY_BISECT_FILES:-}" >"${out}/requested.txt"
plan_status=0
bun scripts/ci/train-bisect.ts plan "${tier}" "${out}/requested.txt" "${out}/plan.tsv" || plan_status=$?
[[ ${plan_status} -ne 0 ]] && echo "❌ train-bisect: the file list was refused (see above)" | tee -a "${summary}" >&2 && exit "${plan_status}"
mapfile -t run_files < <(awk -F'\t' '$1 == "run" { print "./" $2 }' "${out}/plan.tsv")
while IFS=$'\t' read -r kind path; do
  [[ ${kind} == "absent" ]] && echo "⚠️ ${path} is not in this tree: it will be reported absent, not run"
done <"${out}/plan.tsv"
sha="$(git rev-parse HEAD)"

if [[ ${#run_files[@]} -gt 0 ]]; then
  # 2. THE SAME SETUP AS A TIER RUN (scripts/ci/test.sh does these three before it runs anything).
  ./scripts/ci/setup.sh
  ./scripts/validate/pinned-toolchain.sh
  ./scripts/local/gen.sh
  timeout_flag=()
  if [[ ${tier} == "int" ]]; then
    timeout_flag=(--timeout 120000)
    # The first Chrome on a fresh runner is slow: paid here, not inside whichever test starts it.
    ./scripts/ci/warm-chrome.sh
  fi

  # 3. THE RUN. One bun process over the named files, swept and stall-watched like a tier's process. No `--coverage`.
  echo "🧪 train-bisect: ${#run_files[@]} ${tier} test file(s) on ${sha}"
  set +e
  ./scripts/test/swept.sh bun scripts/test/stall-watch.ts "${FY_TEST_STALL_SECONDS:-300}" -- \
    bun test --config="bunfig.${tier}.toml" "${timeout_flag[@]}" --reporter=junit --reporter-outfile="${out}/junit.xml" "${run_files[@]}" 2>&1 | tee "${out}/console.log"
  test_status=${PIPESTATUS[0]}
  set -e
else
  test_status=0
fi

# 4. THE VERDICT, per file: result.json is what the cutter reads, the summary is what a person reads.
verdict_status=0
bun scripts/ci/train-bisect.ts verdict "${tier}" "${out}/plan.tsv" "${out}/junit.xml" "${test_status}" "${out}/result.json" "${sha}" | tee -a "${summary}" || verdict_status=${PIPESTATUS[0]}
exit "${verdict_status}"
