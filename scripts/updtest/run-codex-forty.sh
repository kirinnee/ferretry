#!/usr/bin/env bash
# run-codex-forty.sh <treeKey> <runName> : S17 first-turn start, 20 one after the other on a quiet daemon and 20 more while this machine is kept busy
# (CPU hogs of this script's own, 2 per core, ended by their own PIDs). COMPILED fy and fyd by default (UT_COMPILED=0 for the source daemon), dash sh
# by default (UT_SH). Prints both tables with the machine's load before and after. Needs wt-<treeKey> (addtree.sh).
set -u
KEY=$1; NAME=$2
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest} UT_COMPILED=${UT_COMPILED:-1} UT_SH=${UT_SH:-dash}
show() { grep -a "CLAUDE\|PANES THAT\|MODEL SERVER\|^--- \|CODEX PROOF\|compiled fy\|^loop\|FIRST-TURN\|^start |\|^[0-9]* |\|SLOWEST\|DAEMON LOG\|did not get into\|FAILED"; }
echo "##### FORTY $NAME tree=$KEY compiled=$UT_COMPILED sh=$UT_SH host=$(hostname) cores=$(nproc)"
if [ "${UT_ONLY:-}" != busy ]; then
  echo "== QUIET (20 starts, one after the other) load before: $(uptime | sed 's/.*load average/load average/')"
  UT_LOOP=${UT_N:-20} bash "$HERE/${UT_PROOF:-run-codex-proof.sh}" "$KEY" "$NAME-quiet" 2>&1 | show
  echo "load after: $(uptime | sed 's/.*load average/load average/')"
fi
for old in ${UT_STALE:-}; do pf="$UT_TREES/runs/$old/daemon.pid"; [ -f "$pf" ] || continue; p=$(cat "$pf"); if tr '\0' ' ' < /proc/$p/cmdline 2>/dev/null | grep -q "fyd"; then kill -TERM "$p" 2>/dev/null && echo "ended the left-over daemon $p of $old"; fi; done
PIDS=""
cleanup() { for p in $PIDS; do kill "$p" 2>/dev/null; done; PIDS=""; }
trap cleanup EXIT
for _ in $(seq 1 $(( $(nproc) * 2 ))); do (while :; do :; done) & PIDS="$PIDS $!"; done
sleep 20
echo "== BUSY (20 starts while $(( $(nproc) * 2 )) CPU hogs run) load before: $(uptime | sed 's/.*load average/load average/')"
UT_LOOP=${UT_N:-20} bash "$HERE/${UT_PROOF:-run-codex-proof.sh}" "$KEY" "$NAME-busy" 2>&1 | show
echo "load after: $(uptime | sed 's/.*load average/load average/')"
cleanup
echo "##### FORTY $NAME done; evidence $UT_TREES/runs/$NAME-quiet and -busy (report.txt, peek.log, home/logs/fyd.log)"
