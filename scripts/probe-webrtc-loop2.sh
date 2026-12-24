#!/usr/bin/env bash
W=${1:-8}; N=${2:-25}; F=packages/plugins/connections/tests/integration/webrtc/zz-trace.test.ts
out=$(mktemp -d)
for w in $(seq 1 "$W"); do
  (
    for i in $(seq 1 "$N"); do
      if bun test --config=bunfig.int.toml --timeout 120000 "$F" > "$out/w$w.$i.log" 2>&1; then echo ok >> "$out/res"; else echo fail >> "$out/res"; fi
    done
  ) &
done
wait
echo "runs=$((W*N)) ok=$(grep -c ok "$out/res") fail=$(grep -c fail "$out/res")"
for f in "$out"/*.log; do
  if ! grep -q "TRACE-RED round" "$f"; then
    if grep -q "^ 1 fail" "$f"; then echo "=== OTHER RED: $(basename "$f")"; head -30 "$f" | cut -c1-200; fi
    continue
  fi
  echo "=== RED: $(basename "$f")"
  sed -n '/TRACE-RED round/,/TRACE-RED$/p' "$f" | cut -c1-260
done
