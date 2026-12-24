#!/usr/bin/env bash
W=${1:-8}; N=${2:-25}; F=packages/plugins/connections/tests/integration/webrtc/zz-rounds.test.ts
out=$(mktemp -d)
for w in $(seq 1 "$W"); do
  (
    for i in $(seq 1 "$N"); do
      if bun test --config=bunfig.int.toml --timeout 120000 "$F" > "$out/w$w.$i.log" 2>&1; then echo ok >> "$out/res"; else echo fail >> "$out/res"; fi
    done
  ) &
done
wait
echo "processes=$((W*N)) selftests=$((W*N*6)) ok=$(grep -c ok "$out/res") fail=$(grep -c fail "$out/res")"
grep -h "ROUND-RED" "$out"/*.log | sed 's/^.*ROUND-RED [0-9]*: //' | sort | uniq -c
