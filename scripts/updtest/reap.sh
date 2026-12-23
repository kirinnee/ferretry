#!/usr/bin/env bash
# reap.sh <run folder>: at the end of a lane, TERM (one pid at a time, after reading its command line / FY_HOME / UT_ROOT)
# every process that belongs to THIS run folder. Never pkill/killall; matches the folder path exactly.
R=${1:?run folder}
case "$R" in /home/kirin/updtest/runs/?*) ;; *) echo "reap: refusing $R"; exit 2;; esac
for round in 1 2; do
  for p in /proc/[0-9]*; do pid=${p#/proc/}; [ "$pid" = "$$" ] && continue
    a=$(tr '\0' ' ' < $p/cmdline 2>/dev/null); e=$(tr '\0' '\n' < $p/environ 2>/dev/null | grep -E '^(UT_ROOT|FY_HOME)=')
    case "$a" in tee\ *) continue;; esac
    if echo "$a $e" | grep -qE "(^|[ =])${R}(/| |\$)"; then kill -TERM "$pid" 2>/dev/null && echo "reap: TERM $pid $(echo $a | cut -c1-70)"; fi
  done
  sleep 5
done
