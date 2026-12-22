#!/usr/bin/env bash
# shellcheck disable=all
# unit tier: Bun's own parallel mode vs today's serial groups
set -u
export FY_MODEL_CATALOG=off FY_LOCAL_MODELS=off FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off
bun scripts/gen/registries.ts >/dev/null 2>&1
find packages -path '*/node_modules' -prune -o -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) -not -path '*/tests/integration/*' -not -path '*/tests/sit/*' -not -path '*/tests/realworld/*' -not -path '*/tests/perf/*' -print | sort >$OUT/unit-files
echo "unit files: $(wc -l <$OUT/unit-files)   $(cat /proc/loadavg)"
run() { # name, then bun flags
  local name=$1
  shift
  mkdir -p $OUT/$name
  sed "s|^coverageDir = .*|coverageDir = \"$OUT/$name\"|" bunfig.unit.toml >$OUT/$name/bunfig.toml
  if [ "${IMM:-0}" = 1 ]; then sed -i -E 's|^preload = \[(.*)\]$|preload = ["./scripts/exp/immediate.ts", \1]|' $OUT/$name/bunfig.toml; fi
  (
    TIMEFORMAT='%R wall %U user %S sys'
    time timeout 1500 ./scripts/exp/cg.sh $OUT/$name/cg ${PROPS:-} -- ./scripts/test/swept.sh bun test --config=$OUT/$name/bunfig.toml "$@" --coverage --reporter=junit --reporter-outfile=$OUT/$name/junit.xml $(cat $OUT/unit-files) >$OUT/$name/log 2>&1
    echo "exit $?"
  ) 2>&1 | sed "s/^/[$name] /"
  cat $OUT/$name/cg | sed "s/^/[$name] /"
  echo "[$name] load $(cat /proc/loadavg)"
  tail -6 $OUT/$name/log | sed "s/^/[$name]   /"
  grep -aE '^\(fail\)|error: ' $OUT/$name/log | sort | uniq -c | sort -rn | head -${FAILS:-12} | cut -c1-220
  awk '/^SF:/{skip=($0 ~ /\/tests\//)} !skip{print}' $OUT/$name/lcov.info >$OUT/$name/ledger.info
  ./scripts/ci/coverage-ledger.sh unit $OUT/$name/ledger.info 2>&1 | tail -${LEDGER:-6} | cut -c1-300 | sed "s/^/[$name] ledger: /"
}
for m in ${MODES:-iso16 noiso16}; do
  case $m in
  iso*) run $m --parallel=${m#iso} --timings=$OUT/timings.json --update-timings ;;
  noiso*)
    n=${m#noiso}
    run $m --parallel=${n%%[a-z]*} --no-isolate ${FLAGS:-} --timings=$OUT/timings.json --update-timings
    ;;
  serial) run $m ;;
  esac
done
jq -r '.files|to_entries|sort_by(-.value)|.[0:15][]|"\(.value) \(.key)"' $OUT/timings.json
