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
#
# A HANG NAMES ITS FILE, WHILE IT HAPPENS. The reports of a share are read only when the share ends, so before this a job that
# never ended (CI runs 51182680302, 51115477000, 51011663717, 50994814190: cancelled at the 20-minute cap) said nothing about
# which file was running. Now every file prints a start line and an end line (its exit code and seconds) to the job log as it
# happens, and each file has a hard wall cap, FY_PERF_FILE_SECONDS (default 420, over the slowest real file; 0 = no cap): past
# it scripts/test/stall-watch.ts kills the file's process tree saying `GROUP TIMEOUT: group <the file>`, the file fails (a synthetic
# failed case, as any process that failed without naming a test) and the share goes on with the next file.
# Both marker lines are ALSO appended to console.log: perf-tier.sh cuts one file's share of it between them, to say why a file that was
# killed, and so is not re-run, failed.
#
# A FILE THAT WRITES GIGABYTES RUNS ON THE DISK. The files named in config/perf-disk.txt (FY_PERF_DISK_LIST) run with FY_TEST_TMP_BASE
# unset, so their homes are under /tmp: CI's tmpfs is half the runner's memory and they fill it before they have measured anything.
out_dir="${1:?output directory required}"
shift
[[ $# -ge 1 ]] || { echo "❌ usage: $0 <out-dir> <test-file>..." >&2 && exit 2; }
mkdir -p "${out_dir}/files"
: >"${out_dir}/console.log"
: >"${out_dir}/exits.tsv"
status=0
index=0
total=$#
share="$(basename "${out_dir}")"
file_seconds="${FY_PERF_FILE_SECONDS:-420}"
[[ ${file_seconds} =~ ^[0-9]+$ ]] || { echo "❌ FY_PERF_FILE_SECONDS must be a whole number of seconds (0 = no cap)" >&2 && exit 2; }
disk_list="${FY_PERF_DISK_LIST:-config/perf-disk.txt}"
[[ -f ${disk_list} && -r ${disk_list} ]] || { echo "❌ ${disk_list} is not readable: it names the files that need a disk" >&2 && exit 2; }
for file in "$@"; do
  one="${out_dir}/files/$(printf '%03d' "${index}")"
  mkdir -p "${one}"
  index=$((index + 1))
  code=0
  echo "▶ perf ${share} file ${index}/${total}: ${file#./}" | tee -a "${out_dir}/console.log"
  started="$(date +%s)"
  base="${FY_TEST_TMP_BASE:-}"
  # 0 = listed, 1 = not listed; anything else is a list that could not be read, never "not listed".
  listed=0
  grep -qxF -- "${file#./}" "${disk_list}" || listed=$?
  case "${listed}" in
  0) base="" ;;
  1) ;;
  *) echo "❌ ${disk_list} could not be read (grep exit ${listed})" >&2 && exit 2 ;;
  esac
  # FY_TEST_GROUP names the file in the kill message; the group cap IS the file cap (one process per file).
  FY_TEST_TMP_BASE="${base}" FY_TEST_GROUP="${file#./}" FY_TEST_GROUP_SECONDS="${file_seconds}" FY_TEST_FILE_SECONDS="${file_seconds}" \
    ./scripts/test/swept.sh bun scripts/test/stall-watch.ts "${FY_TEST_STALL_SECONDS:-300}" -- \
    bun test --config=bunfig.perf.toml --timeout 120000 --reporter=junit --reporter-outfile="${one}/junit.xml" "${file}" \
    >>"${out_dir}/console.log" 2>&1 || code=$?
  echo "■ perf ${share} file ${index}/${total}: ${file#./} exit ${code} in $(($(date +%s) - started)) s" | tee -a "${out_dir}/console.log"
  # A killed file (stalled, or over its cap) says why NOW, in the job log: its last lines and the watcher's diagnosis.
  if [[ ${code} -eq 124 ]]; then
    echo "⏱ perf ${share}: ${file#./} was KILLED (stalled, or over FY_PERF_FILE_SECONDS=${file_seconds}); the end of its output:"
    tail -n 40 "${out_dir}/console.log" | sed 's/^/    /'
  fi
  printf '%s\t%s\t%s\n' "${code}" "${one}/junit.xml" "${file#./}" >>"${out_dir}/exits.tsv"
  if [[ ${code} -ne 0 && ${status} -eq 0 ]]; then status=${code}; fi
done
bun scripts/ci/perf-junit.ts merge "${out_dir}/junit.xml" "${out_dir}/exits.tsv"
exit "${status}"
