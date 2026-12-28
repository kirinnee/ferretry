#!/usr/bin/env bash
./scripts/validate/typecheck.sh >/tmp/kt.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/kt.$$ | cut -c1-260 | head -50
bun test --config=bunfig.unit.toml --timeout 120000 packages/plugins/board/tests/unit >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/ku.$$ | sort -u | tail -50; grep -B26 '^(fail)' /tmp/ku.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-400 | head -100
CI=true ./scripts/test/swept.sh bun test --timeout 120000 packages/plugins/board/tests/integration/board/design-store.test.ts packages/plugins/board/tests/integration/board/design-asks.test.ts packages/plugins/board/tests/integration/cli/design-disk.test.ts packages/plugins/board/tests/integration/daemon/design.test.ts >/tmp/kn.$$ 2>&1; echo INT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kn.$$ | sort -u; grep -B26 '^(fail)' /tmp/kn.$$ | grep -v '^(pass)' | cut -c1-600 | head -60
bun scripts/validate/route-security.ts 2>&1 | tail -2; bun scripts/validate/banned-globals.ts >/tmp/kg.$$ 2>&1; echo BANNED=$?
for h in a-deadcode a-deadcode-production; do ./scripts/ci/gate-hook.sh $h >/tmp/kk.$$ 2>&1; echo KNIP=$?; grep -A9 -E "Unused (exports|exported|files)" /tmp/kk.$$ | head -14; done
bun test --timeout 120000 scripts/gen/tests >/tmp/kg.$$ 2>&1; echo GEN=$?; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kg.$$ | sort -u; grep -B30 '^(fail)' /tmp/kg.$$ | grep -v '^(pass)' | cut -c1-500 | head -60
echo PATCH; echo ENDPATCH
bash kenda-real.sh 2>&1 | cut -c1-900
