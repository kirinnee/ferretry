#!/usr/bin/env bash
F="packages/plugins/board/daemon/lib/work/design-item.ts packages/plugins/board/daemon/lib/work/plan-item.ts packages/plugins/board/daemon/lib/work/written-pages.ts packages/plugins/board/tests/unit/work/design-words.test.ts"
bunx biome check --write --diagnostic-level=error $F >/tmp/kb.$$ 2>&1; echo BIOME=$?; tail -12 /tmp/kb.$$
bun test --config=bunfig.unit.toml --timeout 120000 packages/plugins/board/tests/unit/work >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/ku.$$ | sort -u | tail -50; grep -B26 '^(fail)' /tmp/ku.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-400 | head -100
CI=true ./scripts/test/swept.sh bun test --timeout 120000 packages/plugins/board/tests/integration/daemon/design.test.ts >/tmp/kn.$$ 2>&1; echo INT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kn.$$ | sort -u; grep -B26 '^(fail)' /tmp/kn.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-600 | head -60
git add -A packages scripts config docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
