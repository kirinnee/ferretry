#!/usr/bin/env bash
# SPIKE: run one command per browser variant inside its own cgroup; print wall s, CPU s, cgroup memory.peak, peak tree RSS, peak chrome procs.
# usage: spike/measure.sh <reps> <command...>     (variants from $VARIANTS, default all)
set -u
reps=$1; shift
T=$HOME/spike-tools
CHS=$T/chrome-headless-shell-linux64/chrome-headless-shell
GPU="--disable-gpu --disable-software-rasterizer"
LEAN="$GPU --disable-background-networking --disable-component-update --disable-extensions --mute-audio --disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,AutofillServerCommunication,CalculateNativeWinOcclusion --disable-site-isolation-trials --renderer-process-limit=2"
declare -A ENV=(
  [today]=""
  [gpu-off]="FY_TEST_CHROME_ARGS=$GPU"
  [lean]="FY_TEST_CHROME_ARGS=$LEAN"
  [shell]="FY_TEST_CHROME_BIN=$CHS"
  [shell-lean]="FY_TEST_CHROME_BIN=$CHS|FY_TEST_CHROME_ARGS=$LEAN"
  [lightpanda]="LP"
)
VARIANTS=${VARIANTS:-today gpu-off lean shell shell-lean lightpanda}
printf '%-11s %3s %7s %7s %8s %8s %5s  %s\n' variant rep wall_s cpu_s cg_peakMB rss_pkMB procs result
for v in $VARIANTS; do for r in $(seq 1 "$reps"); do
  cg=/sys/fs/cgroup/spike-$$-$v-$r; sudo mkdir -p $cg; sudo chown -R "$(id -u)" $cg
  log=$(mktemp); pk=$(mktemp); echo "0 0" > $pk
  (
    sudo sh -c "echo $BASHPID > $cg/cgroup.procs"
    lp=""
    if [ "${ENV[$v]}" = LP ]; then
      port=$((20000 + RANDOM % 20000)); $T/lightpanda serve --host 127.0.0.1 --port $port >/dev/null 2>&1 & lp=$!; sleep 1
      export FY_TEST_CDP_URL=ws://127.0.0.1:$port
    elif [ -n "${ENV[$v]}" ]; then IFS='|' read -ra kv <<< "${ENV[$v]}"; for e in "${kv[@]}"; do export "${e%%=*}=${e#*=}"; done; fi
    "$@" > $log 2>&1; echo $? > $log.rc
    [ -n "$lp" ] && kill $lp
  ) &
  runner=$!; t0=$(date +%s.%N)
  while kill -0 $runner 2>/dev/null; do
    pids=$(cat $cg/cgroup.procs 2>/dev/null | tr '\n' ',' | sed 's/,$//')
    if [ -n "$pids" ]; then
      read rss n < <(ps -o rss=,comm= -p "$pids" 2>/dev/null | awk '{s+=$1; if ($2 ~ /chrome|headless|lightpanda/) c++} END {print s+0, c+0}')
      read prss pn < $pk; [ "$rss" -gt "$prss" ] && prss=$rss; [ "$n" -gt "$pn" ] && pn=$n; echo "$prss $pn" > $pk
    fi
    sleep 0.25
  done
  t1=$(date +%s.%N)
  usage=$(awk '/usage_usec/{print $2}' $cg/cpu.stat); peak=$(cat $cg/memory.peak)
  read prss pn < $pk
  res=$(grep -Eo '^ *[0-9]+ (pass|fail)' $log | tr -s ' ' | tr '\n' ' '); [ -z "$res" ] && res="rc=$(cat $log.rc)"
  printf '%-11s %3s %7.1f %7.1f %8d %8d %5d  %s rc=%s\n' $v $r "$(awk -v a=$t0 -v b=$t1 'BEGIN{print b-a}')" "$(awk -v u=$usage 'BEGIN{print u/1e6}')" $((peak / 1048576)) $((prss / 1024)) $pn "$res" "$(cat $log.rc)"
  [ "$(cat $log.rc)" != 0 ] && { echo "--- $v tail"; grep -E '\(fail\)|error|Error' $log | head -8; }
  sudo rmdir $cg 2>/dev/null
  rm -f $log $log.rc $pk
done; done
