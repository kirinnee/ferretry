#!/usr/bin/env bash
O=$(mktemp -d /tmp/uriel-paper-XXXX); export ZZ_OUT=$O ZZ_PARTS=$1
bun test --config=bunfig.int.toml --timeout 1500000 packages/app/tests/integration/zz-paper2.visual.test.ts > $O/run.txt 2>&1; echo "ZZDIR $O"; tail -30 $O/run.txt | cut -c1-300; wc -l $O/log.txt
