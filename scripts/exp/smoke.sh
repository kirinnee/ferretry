#!/usr/bin/env bash
# shellcheck disable=all
set -u
bun scripts/exp/units.ts scripts/exp/seconds.tsv visual | sed -n '60p;120p;200p;300p;380p' >$OUT/units
time ./scripts/test/swept.sh true
rm -f $OUT/results.jsonl
bun scripts/exp/steal.ts --out $OUT --workers 5 --units $OUT/units --variants base,cache,clock+cache,conc4+cache
bun scripts/exp/summary.ts $OUT/results.jsonl
for v in base clock+cache conc4+cache; do
  d=$(ls -d $OUT/runs/*/ | head -1)
  echo "== $v"
  tail -15 $d/$v/err
  tail -5 $d/$v/log
done
