#!/usr/bin/env bash
# shellcheck disable=all
set -u
awk -F'\t' '$1=="unit" && $2>=8{printf "{\"id\":\"%s\",\"files\":[\"%s\"]}\n",$3,$3}' scripts/exp/seconds-unit.tsv >$OUT/units
rm -f $OUT/results.jsonl
bun scripts/exp/steal.ts --out $OUT --workers 3 --units $OUT/units --variants base,imm --config bunfig.unit.toml --profile 0
jq -rs 'group_by(.unit)[]|(map({(.variant):.})|add) as $r|[$r.base.wall,$r.imm.wall,$r.base.cpu,$r.imm.cpu,$r.base.exit,$r.imm.exit,$r.base.unit]|@tsv' $OUT/results.jsonl | sort -rn
bun scripts/exp/summary.ts $OUT/results.jsonl | head -20
