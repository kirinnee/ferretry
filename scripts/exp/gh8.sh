#!/usr/bin/env bash
# shellcheck disable=all
# the size of one GitHub runner: 8 CPUs and 16 GB (cgroup caps). What fits, and how long it takes.
set -u
export PROPS="-p CPUQuota=800% -p MemoryMax=16G -p MemorySwapMax=0"
O=$OUT
unit() {
  echo "#### unit $1: $2 workers $3"
  mkdir -p $O/$1
  FLAGS="$3" OUT=$O/$1 MODES=noiso$2 LEDGER=2 FAILS=3 bash scripts/exp/unit.sh | grep -v '^[0-9]'
}
if [[ ${ONLY:-unit} == *unit* ]]; then
  unit half 7 --shard=1/2
  unit smol 7 --smol
  unit six 6 ""
fi
if [[ ${ONLY:-} == *tsc* ]]; then for j in 4 2 1; do
  echo "#### typecheck, $j at once"
  CI=true FY_TSC_JOBS=$j ./scripts/exp/cg.sh $O/tsc$j $PROPS -- ./scripts/validate/typecheck.sh 2>&1 | tail -3 | cut -c1-200
done; fi
true
