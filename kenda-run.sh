#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/core/asks packages/plugins/topics packages/plugins/loops 2>&1 | tail -8
git add -A packages docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
./scripts/validate/typecheck.sh >/tmp/ku.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/ku.$$ | cut -c1-300 | head -20
bun test --config=bunfig.unit.toml packages/plugins/loops/tests/unit packages/plugins/topics/tests/unit packages/core/asks/tests/unit/daemon/topics >/tmp/k1.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/k1.$$ | sort -u | head -30; grep -B40 '^(fail)' /tmp/k1.$$ | grep -v '^(pass)' | cut -c1-260 | head -110
