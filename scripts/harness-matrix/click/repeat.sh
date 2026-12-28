#!/usr/bin/env bash
# repeat.sh <n> <name> <matrix.ts args...> — on a test server: run step 1c n times IN A ROW, each its own process, world and out folder
# (~/hm/runs/<name>-<i>), and print one table line per run plus the server's load. Nothing runs in parallel.
# e.g. repeat.sh 10 g10 --program codex --build ~/hm/cbin/<sha>-normal --sha <sha> --steps 1c
set -u
# the exit code of the whole repeat is the worst of the runs: 0 only when every run ended 0
worst=0
n=$1
name=$2
shift 2
bun=${BUN:-/nix/store/4bs658l1lbypg0bilvk49jq1822izf1z-bun-1.4.4/bin/bun}
here=$(cd "$(dirname "$0")/.." && pwd)
for i in $(seq 1 "$n"); do
  out=$HOME/hm/runs/$name-$i
  start=$(date +%s)
  "$bun" "$here/matrix.ts" "$@" --out "$out" >"$HOME/hm/$name-$i.log" 2>&1
  rc=$?
  [ "$rc" -eq 0 ] || worst=$rc
  line=$(grep -E '^\| 1c' "$HOME/hm/$name-$i.log" | cut -c1-420)
  echo "RUN $i rc=$rc $(($(date +%s) - start)) s load $(cut -d' ' -f1-3 /proc/loadavg): ${line:-NO TABLE LINE (empty log is not run)}"
done
echo "REPEAT DONE $name worst-rc=$worst"
exit "$worst"
