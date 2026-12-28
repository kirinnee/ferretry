#!/usr/bin/env bash
F="packages/plugins/board/daemon/lib/work/design-item.ts packages/plugins/board/tests/integration/daemon/harness.ts packages/plugins/board/tests/integration/daemon/design.test.ts packages/plugins/board/tests/unit/work/design-words.test.ts scripts/validate/banned-globals.ts"
bunx biome check --write --diagnostic-level=error $F >/tmp/kb.$$ 2>&1; echo BIOME=$?; grep -v '^ *$' /tmp/kb.$$ | tail -12
bun scripts/validate/route-security.ts --write 2>&1 | tail -2
bun scripts/validate/store-schemas.ts --write 2>&1 | tail -2
bun test --config=bunfig.unit.toml --timeout 120000 packages/plugins/board/tests/unit/work packages/plugins/board/tests/unit/cli packages/plugins/board/tests/unit/*.test.ts >/tmp/ku.$$ 2>&1; echo UNIT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/ku.$$ | sort -u | tail -50; grep -B26 '^(fail)' /tmp/ku.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-400 | head -100
CI=true ./scripts/test/swept.sh bun test --timeout 120000 packages/plugins/board/tests/integration/board/design-store.test.ts packages/plugins/board/tests/integration/cli/design-disk.test.ts packages/plugins/board/tests/integration/daemon/design.test.ts packages/plugins/board/tests/integration/daemon/spec-moves.test.ts packages/plugins/board/tests/integration/daemon/no-review.test.ts >/tmp/kn.$$ 2>&1; echo INT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kn.$$ | sort -u; grep -B26 '^(fail)' /tmp/kn.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-600 | head -60
git add -A packages scripts config docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
bun scripts/validate/banned-globals.ts >/tmp/kg.$$ 2>&1; echo BANNED=$?; tail -4 /tmp/kg.$$ | cut -c1-300
true
