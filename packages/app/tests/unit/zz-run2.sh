#!/usr/bin/env bash
O=$(mktemp -d /tmp/uriel-paper-XXXX); export ZZ_OUT=$O ZZ_PARTS=$1; echo "ZZDIR $O"
if [ "$1" = T ]; then for i in 1 2; do bun test --config=bunfig.int.toml --timeout 120000 --reporter=junit --reporter-outfile=$O/$i.xml packages/app/tests/integration/paint-paper.visual.test.ts > $O/run$i.txt 2>&1; grep -E "^ *[0-9]+ (pass|fail)|\(fail\)" $O/run$i.txt; bun scripts/ci/slow-files.ts junit $O/$i.xml 2>&1 | tail -4; grep -oE '<testsuites[^>]*>' $O/$i.xml; done; bun scripts/ci/browser-tests.ts check 2>&1 | tail -4; exit 0; fi
bun test --config=bunfig.int.toml --timeout 1500000 packages/app/tests/integration/$2.visual.test.ts > $O/run.txt 2>&1; tail -30 $O/run.txt | cut -c1-300
