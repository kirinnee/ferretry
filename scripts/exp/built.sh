#!/usr/bin/env bash
# shellcheck disable=all
set -u
bun scripts/exp/units.ts scripts/exp/seconds.tsv visual >$OUT/units.all
rg -l 'sceneServerCommand' packages -g '*.test.ts' -g '*.test.tsx' >$OUT/server-files
bun -e "const fs=require('fs');const w=new Set(fs.readFileSync('$OUT/server-files','utf8').split('\n'));process.stdout.write(fs.readFileSync('$OUT/units.all','utf8').split('\n').filter(l=>l&&w.has(JSON.parse(l).id)).map(l=>l+'\n').join(''))" >$OUT/units
# prove the build itself first
entry=$PWD/packages/app/tests/integration/fixtures/$(ls packages/app/tests/integration/fixtures | grep -E 'round-safe|all-surfaces|real-app' | head -1)
wc -l <$OUT/units
rm -f $OUT/results.jsonl
bun scripts/exp/steal.ts --out $OUT --workers ${WORKERS:-6} --units $OUT/units --variants ${VARIANTS:-cache,built+cache,built+clock+conc3+cache}
SHOW=30 bun scripts/exp/summary.ts $OUT/results.jsonl
