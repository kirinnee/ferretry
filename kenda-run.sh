#!/usr/bin/env bash
bun test --config=bunfig.unit.toml --timeout 120000 packages/plugins/board/tests/unit/work/zz-pic.test.ts >/tmp/kp.$$ 2>&1; echo PICRC=$?; cut -c1-300 /tmp/kp.$$ | grep -vE '^\s*$' | tail -90
git rm -q --cached packages/plugins/board/tests/unit/work/zz-pic.test.ts; rm -f packages/plugins/board/tests/unit/work/zz-pic.test.ts
( ./scripts/validate/typecheck.sh >/tmp/kt.log 2>&1; echo TSC=$? >/tmp/kt.rc ) &
rm -rf coverage/ku coverage/unit
bun test --config=bunfig.unit.toml --coverage --coverage-reporter=lcov --coverage-dir=coverage/ku --timeout 120000 packages/plugins/board/tests/unit >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/ku.$$ | sort -u | tail -50; grep -B26 '^(fail)' /tmp/ku.$$ | grep -v '^(pass)' | cut -c1-500 | head -60
U=$(ls coverage/ku/lcov.info coverage/unit/lcov.info 2>/dev/null | head -1); echo "UCOV $U"
awk '/^SF:/{f=substr($0,4); ok=(f ~ /board\/.*design/)} ok&&/^DA:/{split(substr($0,4),a,","); if(a[2]==0) print "GAP "f": "a[1]}' $U
CI=true ./scripts/test/swept.sh bun test --timeout 120000 packages/plugins/board/tests/integration/daemon/design.test.ts packages/plugins/board/tests/integration/cli/design-disk.test.ts >/tmp/kn.$$ 2>&1; echo INT=$?; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kn.$$ | sort -u
wait; cat /tmp/kt.rc; grep -E 'error TS' /tmp/kt.log | cut -c1-260 | head -30
for h in a-deadcode a-deadcode-production; do ./scripts/ci/gate-hook.sh $h >/tmp/kk.$$ 2>&1; echo KNIP=$?; grep -A9 -E "Unused (exports|exported|files)" /tmp/kk.$$ | head -14; done
echo PATCH; echo ENDPATCH
