#!/usr/bin/env bash
# shellcheck disable=all
# the whole integration tier as ONE bun command: parallel workers, slowest first, visual files concurrent inside
set -u
export FY_MODEL_CATALOG=off FY_LOCAL_MODELS=off FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off
./scripts/ci/warm-chrome.sh
awk -F'\t' '$1=="int"{print $2*1000, $3}' scripts/exp/seconds.tsv | jq -Rn '{version:1, files: ([inputs|split(" ")|{(.[1]): (.[0]|tonumber)}]|add)}' >$OUT/timings.json
# measured by earlier one-command runs, when they are here: better than the old per-group seconds
[ -s scripts/exp/timings-int.json ] && cp scripts/exp/timings-int.json $OUT/timings.json
# BUILT=1: a dev-server scene is one prebuilt bundle; a shared cache holds every built scene of this run
if [ "${BUILT:-0}" = 1 ]; then
  export FY_TEST_EXP_BUILT=1 FY_TEST_SCENE_CACHE=$OUT/scenes
  rm -rf $OUT/scenes
  mkdir -p $OUT/scenes
fi
list() { find packages -path '*/node_modules' -prune -o -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) -path '*/tests/integration/*' -print | sort; }
case ${WHAT:-rest} in rest) list | grep -v '\.visual\.' ;; visual) list | grep '\.visual\.' ;; all) list ;; esac >$OUT/files
[ -n "${SHARD:-}" ] && bun scripts/exp/shard.ts $OUT/files $OUT/timings.json $SHARD >$OUT/f2 && mv $OUT/f2 $OUT/files
echo "files $(wc -l <$OUT/files) load $(cat /proc/loadavg)"
run() {
  local name=$1
  shift
  mkdir -p $OUT/$name
  sed -e "s|^coverageDir = .*|coverageDir = \"$OUT/$name\"|" -e 's|^coverageReporter = .*|coverageReporter = ["lcov"]|' bunfig.int.toml >$OUT/$name/bunfig.toml
  [ -n "${GLOB:-}" ] && printf 'concurrentTestGlob = "%s"\n' "$GLOB" >>$OUT/$name/bunfig.toml
  # OVERLAP=1: the visual files whose tests pass side by side (every one but scripts/exp/serial-files.txt) run concurrently
  [ "${OVERLAP:-0}" = 1 ] && printf 'concurrentTestGlob = [%s]\n' "$(grep '\.visual\.' $OUT/files | grep -vxF -f scripts/exp/serial-files.txt | sed 's/.*/"&"/' | paste -sd,)" >>$OUT/$name/bunfig.toml
  if [ "${CLOCK:-0}" = 1 ]; then
    export FY_TEST_EXP_CLOCK=1
    sed -i -E 's|^preload = \[(.*)\]$|preload = [\1, "./scripts/exp/profile.ts"]|' $OUT/$name/bunfig.toml
  fi
  local c0=$(awk 'NR==1{print $2+$3+$4+$7+$8+$9, $5+$6}' /proc/stat)
  (
    TIMEFORMAT='%R wall %U user %S sys'
    time timeout ${LIMIT:-2400} ./scripts/exp/cg.sh $OUT/$name/cg ${PROPS:-} -- ./scripts/test/swept.sh bun test --config=$OUT/$name/bunfig.toml --timeout 120000 "$@" --coverage --reporter=junit --reporter-outfile=$OUT/$name/junit.xml $(cat $OUT/files) >$OUT/$name/log 2>&1
    echo "exit $?"
  ) 2>&1 | sed "s/^/[$name] /"
  cat $OUT/$name/cg | sed "s/^/[$name] /"
  local c1=$(awk 'NR==1{print $2+$3+$4+$7+$8+$9, $5+$6}' /proc/stat)
  echo "[$name] machine busy $(echo "$c0 $c1" | awk '{b=$3-$1; i=$4-$2; printf "%.0f%%", 100*b/(b+i)}') load $(cat /proc/loadavg)"
  tail -12 $OUT/$name/log | cut -c1-300 | sed "s/^/[$name]   /"
  grep -aE '^\(fail\)' $OUT/$name/log | sort -u | head -${FAILS:-40} | cut -c1-220
  grep -avE '^SF:' /dev/null
  awk '/^SF:/{skip=($0 ~ /\/tests\//)} !skip{print}' $OUT/$name/lcov.info >$OUT/$name/ledger.info
  ./scripts/ci/coverage-ledger.sh int $OUT/$name/ledger.info 2>&1 | tail -${LEDGER:-12} | cut -c1-300 | sed "s/^/[$name] ledger: /"
}
for m in ${MODES:-p16}; do case $m in
  p*c*)
    w=${m#p}
    run $m --parallel=${w%c*} --no-isolate ${FLAGS:-} --max-concurrency ${w#*c} --timings=$OUT/timings.json --update-timings
    ;;
  p*) run $m --parallel=${m#p} --no-isolate --timings=$OUT/timings.json --update-timings ;;
  esac done
jq -r '.files|to_entries|sort_by(-.value)|.[0:30][]|"\(.value) \(.key)"' $OUT/timings.json
