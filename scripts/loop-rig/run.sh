#!/bin/sh
# run.sh: real Claude Code + the made-up model + the rig, on a test server
set -u
OUT=$(mktemp -d); export RIG_LOG=$OUT/model.jsonl
mkdir -p "$OUT/cc"; printf '{"name":"cc","private":true}' > "$OUT/cc/package.json"
(cd "$OUT/cc" && bun add @anthropic-ai/claude-code-linux-x64@2.1.353 2>&1 | tail -1)
C=$(find "$OUT/cc/node_modules/@anthropic-ai/claude-code-linux-x64" -name 'claude*' -type f -size +1M | head -1); chmod 755 "$C"; "$C" --version || exit 7
PORT=$((17900 + $$ % 900)); bun scripts/loop-rig/model.ts $PORT > "$OUT/model.out" 2>&1 & MP=$!
sh scripts/loop-rig/mkwrap.sh "$C" $PORT "$OUT/wrap.sh"
timeout 900 bun scripts/loop-rig/rig.ts "$OUT/wrap.sh" "$OUT"; rc=$?
kill $MP; echo '--- model'; grep '"main":true' "$RIG_LOG" | cut -c1-1300 | tail -60; rm -rf "$OUT"; exit $rc
