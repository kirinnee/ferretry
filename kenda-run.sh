#!/usr/bin/env bash
F=$(git diff --name-only --diff-filter=AM 474961626426b6df25bb78d2fdd1846a7242697f HEAD -- "*.ts" "*.tsx" "*.json" | grep -v -e route-security.json -e stored-columns/)
bunx biome check --write --diagnostic-level=error $F >/tmp/kb.$$ 2>&1; echo BIOME=$?; grep -v '^ *$' /tmp/kb.$$ | tail -12
bun scripts/validate/route-security.ts --write 2>&1 | tail -2
bun scripts/validate/store-schemas.ts --write 2>&1 | tail -2
bun test --config=bunfig.unit.toml --timeout 120000 packages/plugins/board/tests/unit/work packages/plugins/board/tests/unit/cli packages/plugins/board/tests/unit/*.test.ts >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/ku.$$ | sort -u | tail -50; grep -B26 '^(fail)' /tmp/ku.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-400 | head -100
CI=true ./scripts/test/swept.sh bun test --timeout 120000 packages/plugins/board/tests/integration/board/design-store.test.ts packages/plugins/board/tests/integration/cli/design-disk.test.ts packages/plugins/board/tests/integration/daemon/design.test.ts >/tmp/kn.$$ 2>&1; echo INT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kn.$$ | sort -u; grep -B26 '^(fail)' /tmp/kn.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-600 | head -60
git add -A packages scripts config docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
for h in a-deadcode a-deadcode-production; do ./scripts/ci/gate-hook.sh $h >/tmp/kk.$$ 2>&1; echo KNIP=$?; grep -A9 -E "Unused (exports|exported|files)" /tmp/kk.$$ | head -14; done
bun scripts/validate/banned-globals.ts >/tmp/kg.$$ 2>&1; echo BANNED=$?; tail -4 /tmp/kg.$$ | cut -c1-300
bun scripts/gen/check.ts >/tmp/kg.$$ 2>&1; echo GENCHECK=$?; grep "❌" /tmp/kg.$$ | cut -c1-300 | head
[ "${REAL:-1}" = 1 ] && bash kenda-real.sh 2>&1 | cut -c1-900
