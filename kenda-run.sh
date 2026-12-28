#!/usr/bin/env bash
bunx biome check --diagnostic-level=error packages/cli/tests/integration/support/board-steps.ts 2>&1 | tail -4; echo BIOME=$?
echo PATCH; echo ENDPATCH
for f in board-steps-loops-off board-steps-loops board-steps new-home-work loops-off-keeps-a-running-loop; do timeout 900 bun test --timeout 180000 ./packages/cli/tests/integration/$f-real-daemon.test.ts >/tmp/k1.$$ 2>&1; echo "INT=$? $f"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)' /tmp/k1.$$ | sort -u; grep -A14 '^error:' /tmp/k1.$$ | cut -c1-400 | head -40; done
