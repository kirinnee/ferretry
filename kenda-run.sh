#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/plugins/board 2>&1 | tail -8
git add -A packages; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
bun test --config=bunfig.unit.toml packages/plugins/board/tests/unit --coverage --coverage-reporter=lcov --coverage-dir=coverage/kk >/tmp/k1.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/k1.$$ | sort -u | head -30; grep -B30 '^(fail)' /tmp/k1.$$ | grep -v '^(pass)' | cut -c1-240 | head -70
awk '/^SF:/{f=$0} /^DA:[0-9]+,0$/{if(f ~ /picture-file|design-commands|design-service|design-rules/)print f,$0}' coverage/kk/lcov.info | head -30
CI=true ./scripts/test/swept.sh bun test --timeout 120000 packages/plugins/board/tests/integration/daemon/design.test.ts packages/plugins/board/tests/integration/board/design-store.test.ts packages/plugins/board/tests/integration/cli/design-disk.test.ts >/tmp/k2.$$ 2>&1; echo INT=$?; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/k2.$$ | sort -u; grep -B25 '^(fail)' /tmp/k2.$$ | grep -v '^(pass)' | cut -c1-240 | head -30
./scripts/validate/typecheck.sh >/tmp/kt.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/kt.$$ | cut -c1-260 | head
for h in a-deadcode a-deadcode-production; do ./scripts/ci/gate-hook.sh $h >/tmp/kk.$$ 2>&1; echo KNIP=$?; tail -5 /tmp/kk.$$ | cut -c1-200; done
