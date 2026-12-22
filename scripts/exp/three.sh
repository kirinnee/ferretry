#!/usr/bin/env bash
# shellcheck disable=all
# three whole-tier unit runs, one after another; stops after the run in progress when the server went above MAXLOAD during it
set -u
for m in noiso16 noiso16b noiso16c; do
  before=$(cut -d' ' -f1 /proc/loadavg)
  echo "#### $m starts, load $before"
  echo 0 >$OUT/peak
  (while :; do
    l=$(cut -d' ' -f1 /proc/loadavg)
    awk -v l=$l -v p=$(cat $OUT/peak) 'BEGIN{exit !(l>p)}' && echo $l >$OUT/peak
    sleep 2
  done) &
  sampler=$!
  MODES=$m FAILS=60 bash scripts/exp/unit.sh | grep -v '^[0-9]* packages/'
  kill $sampler
  peak=$(cat $OUT/peak)
  echo "#### $m done, load before $before, peak $peak"
  if awk -v p=$peak -v m=${MAXLOAD:-60} 'BEGIN{exit !(p>m)}'; then
    echo "#### STOPPED: load went above ${MAXLOAD:-60}"
    break
  fi
done
