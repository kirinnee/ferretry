#!/usr/bin/env bash
# shellcheck disable=all
# EXPERIMENT ONLY: run a command in its own cgroup; record CPU seconds and the peak of anonymous memory (what an OOM killer counts).
#   cg.sh <outfile> [-p Prop=value]... -- <command...>
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
out=$1
shift
props=()
while [ "$1" != -- ]; do
  props+=("$1")
  shift
done
shift
exec systemd-run --user --scope --quiet --collect "${props[@]}" bash -c '
out=$1; shift; cg=/sys/fs/cgroup$(cut -d: -f3- /proc/self/cgroup); peak=0
( peak=0; while :; do a=$(( ($(sed -n "s/^anon //p" $cg/memory.stat) + $(sed -n "s/^shmem //p" $cg/memory.stat)) / 1048576 )); [ $a -gt $peak ] && { peak=$a; echo $peak > $out.anon; }; sleep 1; done ) & s=$!
t=$(date +%s%N); "$@"; rc=$?; w=$(( ($(date +%s%N) - t) / 1000000 )); kill $s
cpu=$(sed -n "s/^usage_usec //p" $cg/cpu.stat); thr=$(sed -n "s/^throttled_usec //p" $cg/cpu.stat); oom=$(sed -n "s/^oom_kill //p" $cg/memory.events)
echo "CG wall $((w/1000)) s  cpu $((cpu/1000000)) s  avg cores $((cpu/1000/w)).$(( (cpu/100/w) % 10 ))  peak anon $(cat $out.anon) MB  throttled $((${thr:-0}/1000000)) s  oom_kill $oom  rc $rc" | tee $out; exit $rc' _ "$out" "$@"
