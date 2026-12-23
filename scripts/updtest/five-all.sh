#!/usr/bin/env bash
# five-all.sh <fullsha> <tag> <portbase>: (1) Ferretry's own agent on a NEW key login of deepseek, kimi, minimax (made-up model server, no model chosen), then
# (2) five messages in a row to the own agent (custom gateway), Claude Code and Codex. One run each, compiled, own homes.
SHA=$1; TAG=$2; PB=${3:-7700}
K=fv-${SHA:0:10}
bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
i=0
for combo in strict:deepseek strict:kimi strict:minimax strict: claude: codex:; do
  prog=${combo%%:*}; preset=${combo##*:}; i=$((i+1))
  echo "######## $TAG $prog ${preset:-custom-gateway}"
  UT_PORT=$((PB+i)) UT_PRESET=$preset bash scripts/updtest/run-five.sh $K $prog five-$TAG-$prog-${preset:-plain} 2>&1 | grep -av "^direnv" | grep -a "login add\|model-list\|runtime.put\|start: HTTP\|first turn\|FIVE\|seconds\|second\|arrived\|order\|once\|RED\|OK\|MISSING\|NOT RUN\|409\|PASS\|FAIL\|s \| ms\|exit" | cut -c1-420
done
