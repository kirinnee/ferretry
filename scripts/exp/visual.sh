#!/usr/bin/env bash
# shellcheck disable=all
set -u
bun scripts/exp/units.ts scripts/exp/seconds.tsv visual >$OUT/units.all
if [ -n "${PICK:-}" ]; then awk "$PICK" $OUT/units.all >$OUT/units; else cp $OUT/units.all $OUT/units; fi
rm -f $OUT/results.jsonl
echo "units $(wc -l <$OUT/units) load $(cat /proc/loadavg)"
bun scripts/exp/steal.ts --out $OUT --workers ${WORKERS:-20} --units $OUT/units --variants ${VARIANTS:-base}
SHOW=${SHOW:-25} bun scripts/exp/summary.ts $OUT/results.jsonl
