#!/usr/bin/env bash
BASE=${BASE:-93477538d5f7d2ecc0d1df534bee3f515b0d7727}
F=$(git diff --name-only --diff-filter=AM $BASE HEAD -- "*.ts" "*.tsx" | grep -v kenda-)
bunx biome check --write --diagnostic-level=error $F >/tmp/kb.$$ 2>&1; echo BIOME=$?; grep -v '^ *$' /tmp/kb.$$ | tail -20
bun scripts/validate/route-security.ts --write 2>&1 | tail -1; bun scripts/validate/store-schemas.ts --write 2>&1 | tail -1
rm -rf coverage/ku coverage/kn coverage/unit
bun test --config=bunfig.unit.toml --coverage --coverage-reporter=lcov --coverage-dir=coverage/ku --timeout 120000 packages/plugins/board/tests/unit/work packages/plugins/board/tests/unit/cli packages/plugins/board/tests/unit/*.test.ts >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/ku.$$ | sort -u | tail -50; grep -B26 '^(fail)' /tmp/ku.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-400 | head -140
CI=true ./scripts/test/swept.sh bun test --coverage --coverage-reporter=lcov --coverage-dir=coverage/kn --timeout 120000 packages/plugins/board/tests/integration/board/design-store.test.ts packages/plugins/board/tests/integration/board/design-asks.test.ts packages/plugins/board/tests/integration/cli/design-disk.test.ts packages/plugins/board/tests/integration/daemon/design.test.ts >/tmp/kn.$$ 2>&1; echo INT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kn.$$ | sort -u; grep -B26 '^(fail)' /tmp/kn.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-600 | head -80
gap() { awk -v pat="$2" '/^SF:/{f=substr($0,4); ok=(f ~ pat)} ok&&/^DA:/{split(substr($0,4),a,","); if(a[2]==0) m[f]=m[f]" "a[1]} END{for(k in m) print "GAP "k":"m[k]}' $1; }
U=$(ls coverage/ku/lcov.info coverage/unit/lcov.info 2>/dev/null | head -1); echo "UCOV $U"; gap $U 'board/(cli/lib|daemon/lib/work)/(design|spec-service|lead-lines|stage-service|plan-item)'
gap coverage/kn/lcov.info 'board/(cli/adapters/design|daemon/adapters/(design-asks|store/design))'
git add -A packages scripts config docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
bun test --timeout 120000 scripts/gen/tests >/tmp/kg.$$ 2>&1; echo GEN=$?; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kg.$$ | sort -u; grep -B30 '^(fail)' /tmp/kg.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-500 | head -80
bun test --timeout 120000 scripts/validate/stored-columns.test.ts scripts/validate/store-schemas.test.ts scripts/ci/repo-wide-unit.test.ts >/tmp/kg.$$ 2>&1; echo SCRIPTS=$?; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kg.$$ | sort -u; grep -B30 '^(fail)' /tmp/kg.$$ | grep -v '^(pass)' | cut -c1-500 | head -40
./scripts/validate/typecheck.sh >/tmp/kt.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/kt.$$ | cut -c1-260 | head -50
for h in a-deadcode a-deadcode-production; do ./scripts/ci/gate-hook.sh $h >/tmp/kk.$$ 2>&1; echo KNIP=$?; grep -A9 -E "Unused (exports|exported|files)" /tmp/kk.$$ | head -14; done
bun scripts/validate/banned-globals.ts >/tmp/kg.$$ 2>&1; echo BANNED=$?
bash kenda-real.sh 2>&1 | cut -c1-900
