#!/usr/bin/env bash
# shellcheck disable=all
set -u
export FY_MODEL_CATALOG=off FY_LOCAL_MODELS=off FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off
F=$(awk -F'\t' '$1=="unit" && $2>=12{print $3}' scripts/exp/seconds-unit.tsv)
one() { for f in $F; do
  local s=$(date +%s%N)
  ./scripts/test/swept.sh bun test --config=bunfig.unit.toml "$f" >$OUT/log 2>&1
  local rc=$?
  echo "$1 $((($(date +%s%N) - s) / 1000000)) ms rc=$rc $(grep -aE '^ *[0-9]+ (pass|fail)' $OUT/log | tr -s ' \n' ' ') $f"
done; }
one before
# a zero timer is a whole millisecond; an immediate is one macrotask turn
rg -l 'setTimeout\((\w+), 0\)' packages -g '**/tests/unit/**' -g '**/tests/support/**' | xargs sed -i -E 's/setTimeout\((\w+), 0\)/setImmediate(\1)/g'
git diff --stat | tail -1
one after
