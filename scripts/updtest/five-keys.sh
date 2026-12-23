#!/usr/bin/env bash
# five-keys.sh <fullsha> <tag> <portbase>: Ferretry's own agent on a NEW key login (deepseek, kimi, minimax), never tested: start only,
# (a) the provider's own address kept (made-up key), (b) pointed at the made-up server.
SHA=$1; TAG=$2; PB=${3:-8000}
K=fv-${SHA:0:10}
bash scripts/updtest/addtree.sh $K $SHA >/dev/null 2>&1
i=0
for preset in ${UT_PRESETS:-deepseek kimi minimax}; do
  for keep in 1 0; do
    i=$((i+1))
    UT_PORT=$((PB+i)) UT_PRESET=$preset UT_KEEPADDR=$keep UT_STARTONLY=1 bash scripts/updtest/run-five.sh $K strict sk-$TAG-$preset-keep$keep 2>&1 | grep -a "login add\|model-list refresh\|runtime.put applied\|START ONLY\|DAEMON DID NOT" | cut -c1-420 | sed "s/^/[$TAG $preset keepaddr=$keep] /"
  done
done
