#!/usr/bin/env bash
F=$(git diff --name-only --diff-filter=AM 68225d7dd91bf542bbb79a44cb559594cba4f4bb HEAD -- "*.ts" "*.tsx" "*.json" | grep -v -e route-security.json -e stored-columns/)
bunx biome check --write --diagnostic-level=error $F >/tmp/kb.$$ 2>&1; echo BIOME=$?; grep -v '^ *$' /tmp/kb.$$ | tail -12
bun scripts/validate/route-security.ts --write 2>&1 | tail -2
bun scripts/validate/store-schemas.ts --write 2>&1 | tail -2
git add -A packages scripts config docs; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
CI=true ./scripts/test/swept.sh bun test --timeout 120000 packages/plugins/board/tests/integration/board/design-store.test.ts packages/plugins/board/tests/integration/cli/design-disk.test.ts packages/plugins/board/tests/integration/daemon/design.test.ts >/tmp/kn.$$ 2>&1; echo INT=$?
grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/kn.$$ | sort -u; grep -B26 '^(fail)' /tmp/kn.$$ | grep -v -e '^(pass)' -e 'at async' | cut -c1-600 | head -100
bash kenda-real.sh 2>&1 | cut -c1-900
