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
  if ! grep -q "TRACE-RED" "$f"; then continue; fi
  echo "=== RED: $(basename "$f") ($(wc -l < "$f") lines)"
  grep -n -m1 "TRACE-RED" "$f" | cut -c1-400
  # the trace of the failing round: from the last 'Starting ICE transport' pair before the error up to the end of the file
  grep -n -E "Starting ICE|close|Close|state|State|ICE|candidate|Candidate|description|Description|Failed|Disconnected|remote" "$f" | tail -120 | cut -c1-230
done
