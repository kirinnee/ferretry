#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/core/asks packages/plugins/topics packages/plugins/loops packages/plugins/board 2>&1 | tail -8
git add -A packages docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
./scripts/validate/typecheck.sh >/tmp/ku.$$ 2>&1; echo TSC=$?; grep -E 'error TS' /tmp/ku.$$ | cut -c1-300 | head -20
t() { local n=$1; shift; timeout 1500 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)' /tmp/k1.$$ | sort -u | head -30; grep -B40 '^(fail)' /tmp/k1.$$ | grep -v '^(pass)' | cut -c1-260 | head -110; }
t UNIT --config=bunfig.unit.toml packages/core/asks/tests/unit packages/plugins/topics/tests/unit packages/plugins/loops/tests/unit packages/plugins/board/tests/unit
t INT --timeout 120000 packages/core/asks/tests/integration packages/plugins/loops/tests/integration
t INTB --timeout 120000 packages/plugins/board/tests/integration/cli packages/plugins/board/tests/integration/daemon packages/plugins/board/tests/integration/board/topic-attach.test.ts
t INTC --timeout 120000 packages/cli/tests/integration/support packages/plugins/loops/tests/sit/watch.sit.test.ts
for k in knip.ts knip.production.ts; do timeout 600 bunx knip --config $k >/tmp/kk.$$ 2>&1; echo "KNIP=$? $k"; tail -12 /tmp/kk.$$ | cut -c1-200; done
