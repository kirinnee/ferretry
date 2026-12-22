#!/usr/bin/env bash
# shellcheck disable=all
set -u
bun scripts/exp/units.ts scripts/exp/seconds.tsv visual >$OUT/units.all
awk "${PICK:-NR%24==9}" $OUT/units.all >$OUT/units
wc -l <$OUT/units
rm -f $OUT/results.jsonl
export CHROME_FLAG1="--disable-gpu" CHROME_FLAG2="--disable-gpu --disable-software-rasterizer --disable-gpu-compositing" CHROME_FLAG3="--disable-partial-raster --disable-features=UseSkiaRenderer"
bun scripts/exp/steal.ts --out $OUT --workers ${WORKERS:-4} --units $OUT/units --variants ${VARIANTS:-cache,flag1+cache,flag2+cache,page+cache,nocov+cache} --split 1
TOP=8 SHOW=30 bun scripts/exp/summary.ts $OUT/results.jsonl
jq -rs 'group_by(.variant)[]|.[0].variant as $v|(map(.cpuBy|to_entries)|add|group_by(.key)|map("\(.[0].key) \(map(.value)|add|floor)")|join(", "))|"\($v): \(.)"' $OUT/results.jsonl
