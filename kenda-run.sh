#!/usr/bin/env bash
bunx biome check --write packages/core/asks/contract/v2/right-questions.ts packages/core/asks/tests/unit/daemon/routes/right-questions.test.ts 2>&1 | tail -20
./scripts/validate/typecheck.sh 2>&1 | grep -v '^ok' | tail -30; echo TSC=${PIPESTATUS[0]}
bun test --config=bunfig.unit.toml --timeout 120000 packages/core/asks/tests/unit >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail|skip)' /tmp/ku.$$ | sort -u | tail; grep -B25 '^(fail)' /tmp/ku.$$ | grep -v '^(pass)' | head -120
bun knip --config knip.ts >/tmp/k1.$$ 2>&1; echo KNIP=$?; tail -8 /tmp/k1.$$
git add -A packages docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
