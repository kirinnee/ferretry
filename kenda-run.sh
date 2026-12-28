#!/usr/bin/env bash
F=$(git diff --name-only --diff-filter=AM b534508456c1d5782c53e128be3318822523eb63 HEAD -- "*.ts" "*.tsx" | grep -v kenda-)
bunx biome check --write --diagnostic-level=error $F >/tmp/kb.$$ 2>&1; echo BIOME=$?; grep -v '^ *$' /tmp/kb.$$ | tail -20
git add -A packages; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
( ./scripts/validate/typecheck.sh >/tmp/kt.log 2>&1; echo TSC=$? >/tmp/kt.rc ) &
bun test --config=bunfig.unit.toml --timeout 120000 packages/plugins/board/tests/unit/work packages/plugins/board/tests/unit/cli packages/plugins/board/tests/unit/instructions.test.ts >/tmp/ku.$$ 2>&1; echo UNIT1=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/ku.$$ | sort -u | tail -50; grep -B26 '^(fail)' /tmp/ku.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-500 | head -160
CI=true ./scripts/test/swept.sh bun test --timeout 120000 packages/plugins/board/tests/integration/board/design-store.test.ts packages/plugins/board/tests/integration/board/design-asks.test.ts packages/plugins/board/tests/integration/cli/design-disk.test.ts packages/plugins/board/tests/integration/daemon/design.test.ts >/tmp/kn.$$ 2>&1; echo INT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kn.$$ | sort -u; grep -B26 '^(fail)' /tmp/kn.$$ | grep -v '^(pass)' | cut -c1-600 | head -60
bun test --timeout 120000 scripts/gen/tests >/tmp/kg.$$ 2>&1; echo GEN=$?; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kg.$$ | sort -u; grep -B30 '^(fail)' /tmp/kg.$$ | grep -v '^(pass)' | cut -c1-500 | head -60
wait; cat /tmp/kt.rc; grep -E 'error TS' /tmp/kt.log | cut -c1-260 | head -30
for h in a-deadcode a-deadcode-production; do ./scripts/ci/gate-hook.sh $h >/tmp/kk.$$ 2>&1; echo KNIP=$?; grep -A9 -E "Unused (exports|exported|files)" /tmp/kk.$$ | head -14; done
bun scripts/validate/banned-globals.ts >/tmp/kg.$$ 2>&1; echo BANNED=$?
bash kenda-real.sh 2>&1 | cut -c1-900
rm -rf coverage/ku coverage/unit
bun test --config=bunfig.unit.toml --coverage --coverage-reporter=lcov --coverage-dir=coverage/ku --timeout 120000 packages/plugins/board/tests/unit >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/ku.$$ | sort -u | tail -50; grep -B26 '^(fail)' /tmp/ku.$$ | grep -v '^(pass)' | cut -c1-500 | head -60
U=$(ls coverage/ku/lcov.info coverage/unit/lcov.info 2>/dev/null | head -1)
awk '/^SF:/{f=substr($0,4); ok=(f ~ /board\/.*design/)} ok&&/^DA:/{split(substr($0,4),a,","); if(a[2]==0) print "GAP "f": "a[1]}' $U
