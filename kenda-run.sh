#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/plugins/loops packages/plugins/board 2>&1 | tail -8
git add -A packages docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
bun test --timeout 120000 packages/plugins/loops/tests/integration/shown-commands-run.test.ts >/tmp/kl.$$ 2>&1; echo INT=$?; grep -vE "same  " /tmp/kl.$$ | cut -c1-1200 | head -80
bun test --config=bunfig.unit.toml packages/plugins/loops/tests/unit packages/plugins/board/tests/unit/cli packages/plugins/board/tests/unit/work >/tmp/k1.$$ 2>&1; echo UNIT=$?; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/k1.$$ | sort -u | head -30; grep -B40 '^(fail)' /tmp/k1.$$ | grep -v '^(pass)' | cut -c1-260 | head -80
