#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/plugins/board/tests/unit/work/design-comments.test.ts 2>&1 | tail -5; echo BIOME=$?
rm -rf coverage/unit coverage/ku
bun test --config=bunfig.unit.toml --coverage --coverage-reporter=lcov --coverage-dir=coverage/ku --timeout 120000 packages/plugins/board/tests/unit/work/design-comments.test.ts >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/ku.$$ | sort -u; grep -B26 '^(fail)' /tmp/ku.$$ | cut -c1-300 | head -60
U=$(ls coverage/ku/lcov.info coverage/unit/lcov.info 2>/dev/null | head -1)
awk '/^SF:/{f=substr($0,4); ok=(f ~ /design-comment/)} ok&&/^DA:/{split(substr($0,4),a,","); if(a[2]==0) print "GAP "f": "a[1]}' $U
git add -A packages; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
