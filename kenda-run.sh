#!/usr/bin/env bash
# on the server, in the worktree
H=$(git rev-parse HEAD)
bunx biome check --write packages/plugins/board scripts/validate >/tmp/kb.$$ 2>&1; echo BIOME=$?; tail -60 /tmp/kb.$$
bun scripts/validate/store-schemas.ts --write 2>&1 | tail -8
bun scripts/validate/route-security.ts --write 2>&1 | tail -8
./scripts/validate/typecheck.sh 2>&1 | grep -v '^ok' | tail -50; echo TSC=${PIPESTATUS[0]}
bun test --config=bunfig.unit.toml --timeout 120000 packages/plugins/board/tests/unit/work packages/plugins/board/tests/unit/instructions.test.ts packages/plugins/board/tests/unit/manifest.test.ts >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^error|^ *(Expected|Received)|^ [0-9]+ (pass|fail)|at .*design' /tmp/ku.$$ | tail -70
git add -A packages scripts config docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
