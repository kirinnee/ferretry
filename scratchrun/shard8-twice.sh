#!/usr/bin/env bash
# SCRATCH (never merged): the hash check, then int group shard-8 exactly as preflight calls it, twice in a row, full logs kept.
set -uo pipefail
out=/tmp/shard8-keep-$(date +%H%M%S)
mkdir -p "${out}"
exec > >(tee -a "${out}/all.log") 2>&1
echo "OUT=${out}"
bash scripts/validate/bun-deps-hash.sh >"${out}/hash.log" 2>&1
echo "HASH rc=$?"
tail -3 "${out}/hash.log"
mkdir -p coverage/preflight
for n in 1 2; do
  ./scripts/ci/test.sh int shard-8 >"${out}/run-${n}.log" 2>&1
  echo "RUN ${n} rc=$?"
  grep -c '^(fail)' "${out}/run-${n}.log" || true
done
