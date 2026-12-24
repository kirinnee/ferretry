#!/usr/bin/env bash
# WORKERS PER_WORKER [FILE]: the selftest file run many times beside each other; counts, then the FULL text of every red.
W=${1:-8}; N=${2:-25}; F=${3:-packages/plugins/connections/tests/integration/webrtc/selftest.test.ts}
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
  if grep -q "^ 0 fail" "$f"; then continue; fi
  echo "=== RED: $(basename "$f")"
  grep -v "^$" "$f" | head -40
done
