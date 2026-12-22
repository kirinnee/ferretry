#!/usr/bin/env bash
# shellcheck disable=all
# a 16-CPU, 32 GB runner (cgroup caps): SHARES="1 2" of four equal shares of the screenshots, or WHAT=rest for the other integration files
set -u
export PROPS="-p CPUQuota=1600% -p MemoryMax=32G -p MemorySwapMax=0"
O=$OUT
if [[ ${WHAT:-visual} == rest ]]; then
  mkdir -p $O/rest
  echo "#### non-visual, 16 CPU 32 GB"
  OUT=$O/rest MODES=${MODES:-p12} FAILS=8 bash scripts/exp/int.sh | grep -av '^[0-9]\|(skip)'
  exit 0
fi
for i in ${SHARES:-1 2}; do
  echo "#### screenshots share $i of 4, 16 CPU 32 GB"
  mkdir -p $O/v$i
  s=$(date +%s)
  OUT=$O/v$i SHARD=$i/4 OVERLAP=1 MODES=${MODES:-p12c4} FAILS=8 LEDGER=0 bash scripts/exp/int.sh | grep -av '^[0-9]\|(skip)'
  echo "share $i all-in $(($(date +%s) - s)) s"
done
