#!/usr/bin/env bash
# shellcheck disable=all
set -u
t() {
  local s=$(date +%s%N)
  "$@" >$OUT/$TAGN.log 2>&1
  local rc=$?
  echo "$((($(date +%s%N) - s) / 1000000)) ms  rc=$rc  $TAGN  load $(cut -d' ' -f1 /proc/loadavg)"
}
C=$OUT/tsc
rm -rf $C
TAGN=typecheck-cold
CI=true t ./scripts/validate/typecheck.sh
TAGN=typecheck-fill
CI=true FY_TSC_CACHE_DIR=$C t ./scripts/validate/typecheck.sh
TAGN=typecheck-warm-noedit
CI=true FY_TSC_CACHE_DIR=$C t ./scripts/validate/typecheck.sh
f=$(git ls-files 'packages/plugins/board/daemon/**/*.ts' | rg -v test | head -1)
printf '\nexport const __speedProbe = 1;\n' >>$f
TAGN=typecheck-warm-one-edit-plugin
CI=true FY_TSC_CACHE_DIR=$C t ./scripts/validate/typecheck.sh
git checkout -q -- $f
f=packages/core/ferrets/contract/ports/harness.port.ts
printf '\nexport interface __SpeedProbe { readonly a: number }\n' >>$f
TAGN=typecheck-warm-hub-edit
CI=true FY_TSC_CACHE_DIR=$C t ./scripts/validate/typecheck.sh
git checkout -q -- $f
du -sh $C
for p in $(ls $C | head -80); do :; done
ls $C | wc -l
# every gate hook's own seconds
export FY_CI_SETUP_DONE=1 FY_CI_QUICK_GATES=1 FY_CI_GATE_PARALLEL=${GP:-8} CI=true
TAGN=gates-all
t ./scripts/ci/quick.sh --part gates
sort -t$'\t' -k3 -rn coverage/ci/quick/hooks/results.tsv | head -45
TAGN=format
t ./scripts/ci/quick.sh --part format
TAGN=build
t ./scripts/ci/quick.sh --part build
TAGN=guards
t ./scripts/ci/quick.sh --part guards
TAGN=knip
t ./node_modules/.bin/knip
TAGN=knip-production
t ./node_modules/.bin/knip --config knip.production.ts
TAGN=knip-cache-fill
t ./node_modules/.bin/knip --cache --cache-location $OUT/knip
TAGN=knip-cache-warm
t ./node_modules/.bin/knip --cache --cache-location $OUT/knip
tail -3 $OUT/knip.log $OUT/gates-all.log | cut -c1-200
