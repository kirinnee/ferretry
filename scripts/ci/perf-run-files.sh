#!/usr/bin/env bash
set -euo pipefail

# The perf tier's runner for ONE share of files: EACH FILE IN ITS OWN `bun test` process, one after the other, every
# process swept and stall-watched like every other tier process, the reports merged into one junit.xml.
#
# WHY ONE PROCESS PER FILE. A perf file measures main-thread slices, and a major garbage collection of the heap that
# EARLIER files left in the same process lands inside a LATER file's measured slice. One `bun test` over ~60 files put a
# 403 ms collection inside turn-watch-budget's 50 ms budget (file 46 of 60; a fresh heap: 0 slow slices, +3 M inherited
# objects: 517 ms). A fresh process per file measures each file on a fresh heap, which is what its budget assumes. It is
# NOT done with `Bun.gc(true)` in the tests: docs/standards/testing/index.md forbids it (wedge risk after terminated Workers).
# Cost: one `bun` start-up plus the sweep per file (measured in docs/standards/testing/index.md, "Performance Tests").
#
# Usage: perf-run-files.sh <out-dir> <test-file>...
# Writes <out-dir>/junit.xml (every file's cases; a file whose process failed WITHOUT naming a failed test gets one
# synthetic failed case, so it can never pass by omission) and <out-dir>/console.log, and exits non-zero when any file's
# process did (the first failing status). A failing file does not stop the rest: `scripts/ci/perf-tier.sh` names the
# failing files from the report and re-runs just those once. `scripts/ci/perf-tier.sh` is its only caller (it can be
# pointed at another executable through FY_PERF_RUN_FILES, which its test does).
out_dir="${1:?output directory required}"
shift
[[ $# -ge 1 ]] || { echo "❌ usage: $0 <out-dir> <test-file>..." >&2 && exit 2; }
mkdir -p "${out_dir}/files"
: >"${out_dir}/console.log"
: >"${out_dir}/exits.tsv"
status=0
index=0
for file in "$@"; do
  one="${out_dir}/files/$(printf '%03d' "${index}")"
  mkdir -p "${one}"
  index=$((index + 1))
  code=0
  ./scripts/test/swept.sh bun scripts/test/stall-watch.ts "${FY_TEST_STALL_SECONDS:-300}" -- \
    bun test --config=bunfig.perf.toml --timeout 120000 --reporter=junit --reporter-outfile="${one}/junit.xml" "${file}" \
    >>"${out_dir}/console.log" 2>&1 || code=$?
  printf '%s\t%s\t%s\n' "${code}" "${one}/junit.xml" "${file#./}" >>"${out_dir}/exits.tsv"
  if [[ ${code} -ne 0 && ${status} -eq 0 ]]; then status=${code}; fi
done
bun scripts/ci/perf-junit.ts merge "${out_dir}/junit.xml" "${out_dir}/exits.tsv"
exit "${status}"
